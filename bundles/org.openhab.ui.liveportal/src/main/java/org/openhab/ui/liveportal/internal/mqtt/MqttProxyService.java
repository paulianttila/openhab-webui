/*
 * Copyright (c) 2010-2026 Contributors to the openHAB project
 *
 * See the NOTICE file(s) distributed with this work for additional
 * information.
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * http://www.eclipse.org/legal/epl-2.0
 *
 * SPDX-License-Identifier: EPL-2.0
 */
package org.openhab.ui.liveportal.internal.mqtt;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.eclipse.jdt.annotation.Nullable;
import org.openhab.core.common.ThreadPoolManager;
import org.openhab.core.config.core.ConfigUtil;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnection;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnectionConfig;
import org.openhab.core.io.transport.mqtt.MqttConnectionState;
import org.openhab.core.io.transport.mqtt.MqttMessageSubscriber;
import org.openhab.core.thing.Thing;
import org.openhab.core.thing.ThingRegistry;
import org.openhab.core.thing.ThingTypeUID;
import org.openhab.ui.liveportal.internal.LivePortalConfiguration;
import org.openhab.ui.liveportal.internal.LivePortalTile;
import org.osgi.service.component.annotations.Activate;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.Deactivate;
import org.osgi.service.component.annotations.Reference;
import org.osgi.service.component.annotations.ReferenceCardinality;
import org.osgi.service.component.annotations.ReferencePolicy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.sse.OutboundSseEvent;
import jakarta.ws.rs.sse.Sse;
import jakarta.ws.rs.sse.SseEventSink;

/**
 * Server-side multi-broker MQTT proxy built on {@code org.openhab.core.io.transport.mqtt}.
 * Discovers existing {@code mqtt:broker} Things from {@link ThingRegistry} and dedicated
 * {@link LivePortalMqttBrokerService} factory instances, opening isolated on-demand
 * {@link MqttBrokerConnection}s only while admin SSE clients are actively listening.
 *
 * @author Pauli Anttila - Initial contribution
 */
@Component(service = MqttProxyService.class)
@NonNullByDefault
public class MqttProxyService {

    public static final int ALIVE_INTERVAL_SECONDS = 15;
    public static final long IDLE_TEARDOWN_GRACE_MS = 15_000L;
    private static final ThingTypeUID MQTT_BROKER_TYPE = new ThingTypeUID("mqtt", "broker");
    private static final ThingTypeUID MQTT_SYSTEM_BROKER_TYPE = new ThingTypeUID("mqtt", "systemBroker");

    private final Logger logger = LoggerFactory.getLogger(MqttProxyService.class);
    private final ThingRegistry thingRegistry;
    private final LivePortalTile livePortalTile;
    private final Map<String, LivePortalMqttBrokerService> dedicatedBrokers = new ConcurrentHashMap<>();
    private final Map<String, BrokerSession> sessions = new ConcurrentHashMap<>();
    private final ScheduledExecutorService scheduler = ThreadPoolManager
            .getScheduledPool(ThreadPoolManager.THREAD_POOL_NAME_COMMON);
    private final ScheduledFuture<?> maintenanceJob;

    @Activate
    public MqttProxyService(@Reference ThingRegistry thingRegistry, @Reference LivePortalTile livePortalTile) {
        this.thingRegistry = thingRegistry;
        this.livePortalTile = livePortalTile;
        this.maintenanceJob = scheduler.scheduleWithFixedDelay(this::runMaintenance, ALIVE_INTERVAL_SECONDS,
                ALIVE_INTERVAL_SECONDS, TimeUnit.SECONDS);
    }

    @Reference(cardinality = ReferenceCardinality.MULTIPLE, policy = ReferencePolicy.DYNAMIC)
    public void addDedicatedBroker(LivePortalMqttBrokerService broker) {
        dedicatedBrokers.put(broker.getId(), broker);
    }

    public void removeDedicatedBroker(LivePortalMqttBrokerService broker) {
        dedicatedBrokers.remove(broker.getId());
        BrokerSession session = sessions.remove(broker.getId());
        if (session != null) {
            session.closeAll();
        }
    }

    @Deactivate
    public void deactivate() {
        maintenanceJob.cancel(true);
        for (BrokerSession session : sessions.values()) {
            session.closeAll();
        }
        sessions.clear();
    }

    /**
     * Lists all available MQTT brokers (Thing-backed and dedicated) with safe metadata only (no credentials).
     */
    public List<BrokerInfoDTO> listBrokers() {
        LivePortalConfiguration portalCfg = livePortalTile.getConfiguration();
        List<BrokerInfoDTO> result = new ArrayList<>();

        if (portalCfg.discoverMqttBrokerThings) {
            for (Thing thing : thingRegistry.getAll()) {
                ThingTypeUID type = thing.getThingTypeUID();
                if (!MQTT_BROKER_TYPE.equals(type) && !MQTT_SYSTEM_BROKER_TYPE.equals(type)) {
                    continue;
                }
                MqttBrokerConnectionConfig cfg = resolveThingBrokerConfig(thing);
                String host = cfg != null ? cfg.host : null;
                if (cfg == null || host == null || host.isBlank()) {
                    continue;
                }
                String id = "thing:" + thing.getUID().getAsString();
                String label = thing.getLabel();
                String displayName = (label != null && !label.isBlank()) ? label : thing.getUID().getId();
                Integer cfgPort = cfg.port;
                int port = cfgPort != null ? cfgPort.intValue() : (cfg.secure ? 8883 : 1883);
                BrokerSession session = sessions.get(id);
                result.add(new BrokerInfoDTO(id, displayName, host, port, cfg.secure, "thing",
                        portalCfg.defaultMqttTopicFilter, session != null && session.isConnected(),
                        session != null ? session.getClientCount() : 0));
            }
        }

        for (LivePortalMqttBrokerService broker : dedicatedBrokers.values()) {
            LivePortalMqttBrokerConfig cfg = broker.getConfiguration();
            if (cfg.host.isBlank()) {
                continue;
            }
            String id = broker.getId();
            String displayName = !cfg.name.isBlank() ? cfg.name : cfg.host;
            Integer cfgPort = cfg.port;
            int port = cfgPort != null ? cfgPort.intValue() : (cfg.secure ? 8883 : 1883);
            BrokerSession session = sessions.get(id);
            result.add(new BrokerInfoDTO(id, displayName, cfg.host, port, cfg.secure, "custom",
                    cfg.defaultTopicFilter.isBlank() ? portalCfg.defaultMqttTopicFilter : cfg.defaultTopicFilter,
                    session != null && session.isConnected(), session != null ? session.getClientCount() : 0));
        }

        return result;
    }

    public boolean hasBroker(String brokerId) {
        return resolveBrokerConfig(brokerId).isPresent();
    }

    /**
     * Subscribes an admin SSE client to the requested broker and topic filter.
     *
     * @return {@code true} if the broker exists and the subscription was registered, {@code false} if unknown broker.
     */
    public boolean subscribe(String brokerId, @Nullable String topicFilter, Sse sse, SseEventSink sink) {
        Optional<MqttBrokerConnectionConfig> resolvedOpt = resolveBrokerConfig(brokerId);
        if (resolvedOpt.isEmpty()) {
            return false;
        }
        LivePortalConfiguration portalCfg = livePortalTile.getConfiguration();
        String effectiveFilter = (topicFilter != null && !topicFilter.isBlank()) ? topicFilter.trim()
                : portalCfg.defaultMqttTopicFilter;
        long timeoutMs = portalCfg.mqttSessionTimeoutMinutes > 0
                ? TimeUnit.MINUTES.toMillis(portalCfg.mqttSessionTimeoutMinutes)
                : 0L;
        long expiresAt = timeoutMs > 0 ? System.currentTimeMillis() + timeoutMs : 0L;

        BrokerSession session = sessions.computeIfAbsent(brokerId,
                id -> new BrokerSession(id, resolvedOpt.get(), portalCfg.mqttMaxPayloadBytes));
        if (session != null) {
            session.addClient(new SseClientHandle(sse, sink, effectiveFilter, expiresAt));
        }
        return true;
    }

    /**
     * Publishes a message to the specified broker.
     */
    public CompletableFuture<Boolean> publish(String brokerId, String topic, String payload, int qos, boolean retain) {
        Optional<MqttBrokerConnectionConfig> resolvedOpt = resolveBrokerConfig(brokerId);
        if (resolvedOpt.isEmpty()) {
            return CompletableFuture.completedFuture(false);
        }
        byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
        int clampedQos = Math.max(0, Math.min(2, qos));

        BrokerSession existing = sessions.get(brokerId);
        if (existing != null && existing.isConnected()) {
            return existing.publish(topic, bytes, clampedQos, retain);
        }

        // Short-lived isolated publish connection when no active stream session exists
        MqttBrokerConnection conn = createConnection(resolvedOpt.get());
        return conn.start().thenCompose(started -> {
            if (!Boolean.TRUE.equals(started)) {
                return CompletableFuture.completedFuture(false);
            }
            return conn.publish(topic, bytes, clampedQos, retain).whenComplete((ok, err) -> conn.stop());
        });
    }

    /**
     * Visible for testing: runs one maintenance cycle (heartbeats, timeouts, idle teardown).
     */
    void runMaintenance() {
        long now = System.currentTimeMillis();
        for (Map.Entry<String, BrokerSession> entry : sessions.entrySet()) {
            BrokerSession session = entry.getValue();
            session.maintain(now);
            if (session.shouldTeardown(now)) {
                if (sessions.remove(entry.getKey(), session)) {
                    session.closeAll();
                }
            }
        }
    }

    protected MqttBrokerConnection createConnection(MqttBrokerConnectionConfig cfg) {
        String cfgHost = cfg.host;
        String host = cfgHost != null ? cfgHost : "localhost";
        String clientId = "openhab-liveportal-" + UUID.randomUUID().toString().substring(0, 8);
        MqttBrokerConnection conn = new MqttBrokerConnection(cfg.protocol, cfg.mqttVersion, host, cfg.port, cfg.secure,
                cfg.hostnameValidated, clientId);
        String username = cfg.username;
        if (username != null && !username.isBlank()) {
            conn.setCredentials(username, cfg.password);
        }
        Integer keepAlive = cfg.keepAlive;
        if (keepAlive != null && keepAlive.intValue() > 0) {
            conn.setKeepAliveInterval(keepAlive.intValue());
        }
        return conn;
    }

    Optional<MqttBrokerConnectionConfig> resolveBrokerConfig(String brokerId) {
        if (brokerId.startsWith("thing:")) {
            if (!livePortalTile.getConfiguration().discoverMqttBrokerThings) {
                return Optional.empty();
            }
            String uid = brokerId.substring("thing:".length());
            for (Thing thing : thingRegistry.getAll()) {
                if (thing.getUID().getAsString().equals(uid)) {
                    return Optional.ofNullable(resolveThingBrokerConfig(thing));
                }
            }
            return Optional.empty();
        }
        LivePortalMqttBrokerService custom = dedicatedBrokers.get(brokerId);
        if (custom != null) {
            LivePortalMqttBrokerConfig cfg = custom.getConfiguration();
            if (!cfg.host.isBlank()) {
                return Optional.of(
                        cfg.toConnectionConfig("openhab-liveportal-" + UUID.randomUUID().toString().substring(0, 8)));
            }
        }
        return Optional.empty();
    }

    private @Nullable MqttBrokerConnectionConfig resolveThingBrokerConfig(Thing thing) {
        try {
            return ConfigUtil.resolveVariables(thing.getConfiguration()).as(MqttBrokerConnectionConfig.class);
        } catch (IllegalArgumentException e) {
            logger.warn("Failed to resolve variables in MQTT broker Thing '{}': {}", thing.getUID(), e.getMessage());
            return thing.getConfiguration().as(MqttBrokerConnectionConfig.class);
        }
    }

    /**
     * Checks whether a concrete MQTT topic matches an MQTT wildcard subscription filter ({@code +} / {@code #}).
     */
    static boolean topicMatchesFilter(String topic, String filter) {
        if ("#".equals(filter) || topic.equals(filter)) {
            return true;
        }
        String[] topicLevels = topic.split("/", -1);
        String[] filterLevels = filter.split("/", -1);
        for (int i = 0; i < filterLevels.length; i++) {
            String f = filterLevels[i];
            if ("#".equals(f)) {
                return true;
            }
            if (i >= topicLevels.length) {
                return false;
            }
            if (!"+".equals(f) && !f.equals(topicLevels[i])) {
                return false;
            }
        }
        return topicLevels.length == filterLevels.length;
    }

    private final class BrokerSession implements MqttMessageSubscriber {

        private final String brokerId;
        private final MqttBrokerConnectionConfig config;
        private final int maxPayloadBytes;
        private final List<SseClientHandle> clients = new CopyOnWriteArrayList<>();
        private final Map<String, Boolean> subscribedFilters = new ConcurrentHashMap<>();
        private volatile @Nullable MqttBrokerConnection connection;
        private volatile long idleSinceMs = 0L;

        BrokerSession(String brokerId, MqttBrokerConnectionConfig config, int maxPayloadBytes) {
            this.brokerId = brokerId;
            this.config = config;
            this.maxPayloadBytes = Math.max(1024, maxPayloadBytes);
        }

        synchronized void addClient(SseClientHandle client) {
            idleSinceMs = 0L;
            clients.add(client);
            ensureConnectedAndSubscribed(client.topicFilter);
            client.sendEvent("status", Map.of("brokerId", brokerId, "state", isConnected() ? "connected" : "connecting",
                    "topicFilter", client.topicFilter));
        }

        private void ensureConnectedAndSubscribed(String topicFilter) {
            MqttBrokerConnection conn = this.connection;
            if (conn == null) {
                conn = createConnection(config);
                this.connection = conn;
                final MqttBrokerConnection activeConn = conn;
                conn.start().thenAccept(started -> {
                    if (Boolean.TRUE.equals(started)) {
                        logger.debug("Live Portal MQTT proxy connected to '{}'", brokerId);
                        broadcastStatus("connected");
                        for (String filter : subscribedFilters.keySet()) {
                            activeConn.subscribe(filter, this);
                        }
                    } else {
                        logger.warn("Live Portal MQTT proxy failed to connect to '{}'", brokerId);
                        broadcastStatus("error");
                    }
                }).exceptionally(ex -> {
                    logger.warn("Live Portal MQTT proxy error for '{}': {}", brokerId, ex.getMessage());
                    broadcastStatus("error");
                    return null;
                });
            }
            if (subscribedFilters.putIfAbsent(topicFilter, Boolean.TRUE) == null) {
                if (conn.connectionState() == MqttConnectionState.CONNECTED) {
                    conn.subscribe(topicFilter, this);
                }
            }
        }

        boolean isConnected() {
            MqttBrokerConnection conn = this.connection;
            return conn != null && conn.connectionState() == MqttConnectionState.CONNECTED;
        }

        int getClientCount() {
            return clients.size();
        }

        CompletableFuture<Boolean> publish(String topic, byte[] payload, int qos, boolean retain) {
            MqttBrokerConnection conn = this.connection;
            if (conn == null) {
                return CompletableFuture.completedFuture(false);
            }
            return conn.publish(topic, payload, qos, retain);
        }

        @Override
        public void processMessage(String topic, byte[] payload) {
            if (clients.isEmpty()) {
                return;
            }
            boolean truncated = payload.length > maxPayloadBytes;
            byte[] slice = truncated ? Arrays.copyOf(payload, maxPayloadBytes) : payload;
            String decoded;
            boolean binary = false;
            try {
                decoded = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                        .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(slice)).toString();
            } catch (CharacterCodingException e) {
                binary = true;
                decoded = Base64.getEncoder().encodeToString(slice);
            }
            MqttMessageDTO dto = new MqttMessageDTO(brokerId, topic, decoded, payload.length, truncated, binary,
                    System.currentTimeMillis());

            List<SseClientHandle> dead = new ArrayList<>();
            for (SseClientHandle client : clients) {
                if (!topicMatchesFilter(topic, client.topicFilter)) {
                    continue;
                }
                if (!client.sendMessage(dto)) {
                    dead.add(client);
                }
            }
            if (!dead.isEmpty()) {
                removeClients(dead);
            }
        }

        void maintain(long now) {
            List<SseClientHandle> dead = new ArrayList<>();
            for (SseClientHandle client : clients) {
                if (client.isExpired(now)) {
                    client.sendEvent("timeout", Map.of("reason", "idle_timeout", "brokerId", brokerId));
                    client.close();
                    dead.add(client);
                } else if (!client.sendEvent("alive", Map.of("interval", ALIVE_INTERVAL_SECONDS))) {
                    dead.add(client);
                }
            }
            if (!dead.isEmpty()) {
                removeClients(dead);
            }
            if (clients.isEmpty() && idleSinceMs == 0L) {
                idleSinceMs = now;
            }
        }

        boolean shouldTeardown(long now) {
            return clients.isEmpty() && idleSinceMs > 0L && (now - idleSinceMs) >= IDLE_TEARDOWN_GRACE_MS;
        }

        private synchronized void removeClients(Collection<SseClientHandle> toRemove) {
            clients.removeAll(toRemove);
            for (SseClientHandle client : toRemove) {
                client.close();
            }
            if (clients.isEmpty() && idleSinceMs == 0L) {
                idleSinceMs = System.currentTimeMillis();
            }
        }

        private void broadcastStatus(String state) {
            List<SseClientHandle> dead = new ArrayList<>();
            for (SseClientHandle client : clients) {
                if (!client.sendEvent("status", Map.of("brokerId", brokerId, "state", state))) {
                    dead.add(client);
                }
            }
            if (!dead.isEmpty()) {
                removeClients(dead);
            }
        }

        synchronized void closeAll() {
            for (SseClientHandle client : clients) {
                client.close();
            }
            clients.clear();
            MqttBrokerConnection conn = this.connection;
            this.connection = null;
            if (conn != null) {
                for (String filter : subscribedFilters.keySet()) {
                    try {
                        conn.unsubscribe(filter, this);
                    } catch (RuntimeException e) {
                        logger.debug("Error unsubscribing '{}' on '{}': {}", filter, brokerId, e.getMessage());
                    }
                }
                subscribedFilters.clear();
                conn.stop();
                logger.debug("Live Portal MQTT proxy disconnected from '{}'", brokerId);
            }
        }
    }

    private static final class SseClientHandle {
        private final Sse sse;
        private final SseEventSink sink;
        private final String topicFilter;
        private final long expiresAtMs;

        SseClientHandle(Sse sse, SseEventSink sink, String topicFilter, long expiresAtMs) {
            this.sse = sse;
            this.sink = sink;
            this.topicFilter = topicFilter;
            this.expiresAtMs = expiresAtMs;
        }

        boolean isExpired(long now) {
            return expiresAtMs > 0L && now >= expiresAtMs;
        }

        boolean sendMessage(MqttMessageDTO dto) {
            return sendEvent("message", dto);
        }

        boolean sendEvent(String name, Object data) {
            if (sink.isClosed()) {
                return false;
            }
            try {
                OutboundSseEvent event = sse.newEventBuilder().name(name).mediaType(MediaType.APPLICATION_JSON_TYPE)
                        .data(data).build();
                sink.send(event).whenComplete((res, ex) -> {
                    if (ex != null) {
                        close();
                    }
                });
                return true;
            } catch (RuntimeException e) {
                close();
                return false;
            }
        }

        void close() {
            try {
                if (!sink.isClosed()) {
                    sink.close();
                }
            } catch (RuntimeException ignored) {
                // already closed
            }
        }
    }

    public static class BrokerInfoDTO {
        public final String id;
        public final String name;
        public final String host;
        public final int port;
        public final boolean secure;
        public final String source;
        public final String defaultTopicFilter;
        public final boolean connected;
        public final int activeClients;

        public BrokerInfoDTO(String id, String name, String host, int port, boolean secure, String source,
                String defaultTopicFilter, boolean connected, int activeClients) {
            this.id = id;
            this.name = name;
            this.host = host;
            this.port = port;
            this.secure = secure;
            this.source = source;
            this.defaultTopicFilter = defaultTopicFilter;
            this.connected = connected;
            this.activeClients = activeClients;
        }
    }

    public static class MqttMessageDTO {
        public final String brokerId;
        public final String topic;
        public final String payload;
        public final int size;
        public final boolean truncated;
        public final boolean binary;
        public final long timestamp;

        public MqttMessageDTO(String brokerId, String topic, String payload, int size, boolean truncated,
                boolean binary, long timestamp) {
            this.brokerId = brokerId;
            this.topic = topic;
            this.payload = payload;
            this.size = size;
            this.truncated = truncated;
            this.binary = binary;
            this.timestamp = timestamp;
        }
    }
}
