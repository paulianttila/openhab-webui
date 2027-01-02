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

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.eclipse.jdt.annotation.Nullable;
import org.openhab.core.common.ThreadPoolManager;
import org.openhab.core.config.core.ConfigUtil;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnection;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnection.Protocol;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnectionConfig;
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

import jakarta.ws.rs.sse.Sse;
import jakarta.ws.rs.sse.SseEventSink;

/**
 * Server-side multi-broker MQTT proxy built on
 * {@code org.openhab.core.io.transport.mqtt}.
 * Discovers existing {@code mqtt:broker} Things from {@link ThingRegistry} and
 * dedicated
 * {@link LivePortalMqttBrokerService} factory instances, opening isolated
 * on-demand
 * {@link MqttBrokerConnection}s only while admin SSE clients are actively
 * listening.
 *
 * @author Pauli Anttila - Initial contribution
 */
@Component(service = MqttProxyService.class)
@NonNullByDefault
public class MqttProxyService {

    public static final int ALIVE_INTERVAL_SECONDS = 15;
    public static final long IDLE_TEARDOWN_GRACE_MS = 15_000L;
    public static final String SETTINGS_BROKER_PREFIX = "settings:";
    private static final ThingTypeUID MQTT_BROKER_TYPE = new ThingTypeUID("mqtt", "broker");
    private static final ThingTypeUID MQTT_SYSTEM_BROKER_TYPE = new ThingTypeUID("mqtt", "systemBroker");

    private final Logger logger = LoggerFactory.getLogger(MqttProxyService.class);
    private final ThingRegistry thingRegistry;
    private final LivePortalTile livePortalTile;
    private final Map<String, LivePortalMqttBrokerService> dedicatedBrokers = new ConcurrentHashMap<>();
    private final Map<String, MqttBrokerSession> sessions = new ConcurrentHashMap<>();
    private final ScheduledExecutorService scheduler = ThreadPoolManager
            .getScheduledPool(ThreadPoolManager.THREAD_POOL_NAME_COMMON);
    private final ScheduledFuture<?> maintenanceJob;
    private final Runnable configChangeListener = this::closeSettingsSessions;

    @Activate
    public MqttProxyService(@Reference ThingRegistry thingRegistry, @Reference LivePortalTile livePortalTile) {
        this.thingRegistry = thingRegistry;
        this.livePortalTile = livePortalTile;
        this.livePortalTile.addConfigurationListener(configChangeListener);
        this.maintenanceJob = scheduler.scheduleWithFixedDelay(this::runMaintenance, ALIVE_INTERVAL_SECONDS,
                ALIVE_INTERVAL_SECONDS, TimeUnit.SECONDS);
    }

    @Reference(cardinality = ReferenceCardinality.MULTIPLE, policy = ReferencePolicy.DYNAMIC)
    public void addDedicatedBroker(LivePortalMqttBrokerService broker) {
        dedicatedBrokers.put(broker.getId(), broker);
    }

    public void removeDedicatedBroker(LivePortalMqttBrokerService broker) {
        dedicatedBrokers.remove(broker.getId());
        MqttBrokerSession session = sessions.remove(broker.getId());
        if (session != null) {
            session.closeAll();
        }
    }

    @Deactivate
    public void deactivate() {
        livePortalTile.removeConfigurationListener(configChangeListener);
        maintenanceJob.cancel(true);
        for (MqttBrokerSession session : sessions.values()) {
            session.closeAll();
        }
        sessions.clear();
    }

    private void closeSettingsSessions() {
        for (Map.Entry<String, MqttBrokerSession> entry : sessions.entrySet()) {
            if (entry.getKey().startsWith(SETTINGS_BROKER_PREFIX)) {
                MqttBrokerSession session = entry.getValue();
                if (sessions.remove(entry.getKey(), session)) {
                    session.closeAll();
                }
            }
        }
    }

    /**
     * Lists all available MQTT brokers (Thing-backed and dedicated) with safe
     * metadata only (no credentials).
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
                MqttBrokerSession session = sessions.get(id);
                result.add(new BrokerInfoDTO(id, displayName, host, port, cfg.secure, "thing",
                        portalCfg.defaultMqttTopicFilter, session != null && session.isConnected(),
                        session != null ? session.getClientCount() : 0));
            }
        }

        List<String> brokerSpecs = portalCfg.mqttBrokers;
        for (int i = 0; i < brokerSpecs.size(); i++) {
            MqttBrokerUriParser.ParsedBrokerSpec parsed = MqttBrokerUriParser.parse(brokerSpecs.get(i),
                    portalCfg.defaultMqttTopicFilter);
            if (parsed == null) {
                continue;
            }
            String id = SETTINGS_BROKER_PREFIX + i;
            MqttBrokerSession session = sessions.get(id);
            String cfgHost = parsed.config.host;
            String host = cfgHost != null ? cfgHost : "";
            Integer cfgPort = parsed.config.port;
            int port = cfgPort != null ? cfgPort.intValue() : (parsed.config.secure ? 8883 : 1883);
            result.add(new BrokerInfoDTO(id, parsed.name, host, port, parsed.config.secure, "settings",
                    parsed.defaultTopicFilter, session != null && session.isConnected(),
                    session != null ? session.getClientCount() : 0));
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
            MqttBrokerSession session = sessions.get(id);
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
     * @return {@code true} if the broker exists and the subscription was
     *         registered, {@code false} if unknown broker.
     */
    public boolean subscribe(String brokerId, @Nullable String topicFilter, Sse sse, SseEventSink sink) {
        return subscribeMany(List.of(brokerId), topicFilter, sse, sink);
    }

    /**
     * Subscribes a single admin SSE client to one or more brokers over a
     * multiplexed SSE stream.
     *
     * @return {@code true} if at least one requested broker exists and was
     *         registered, {@code false} otherwise.
     */
    public boolean subscribeMany(List<String> brokerIds, @Nullable String topicFilter, Sse sse, SseEventSink sink) {
        Map<String, MqttBrokerConnectionConfig> resolved = new LinkedHashMap<>();
        for (String brokerId : brokerIds) {
            if (brokerId.isBlank() || resolved.containsKey(brokerId)) {
                continue;
            }
            Optional<MqttBrokerConnectionConfig> cfgOpt = resolveBrokerConfig(brokerId);
            if (cfgOpt.isPresent()) {
                resolved.put(brokerId, cfgOpt.get());
            }
        }
        if (resolved.isEmpty()) {
            return false;
        }

        LivePortalConfiguration portalCfg = livePortalTile.getConfiguration();
        String effectiveFilter = (topicFilter != null && !topicFilter.isBlank()) ? topicFilter.trim()
                : portalCfg.defaultMqttTopicFilter;
        long timeoutMs = portalCfg.mqttSessionTimeoutMinutes > 0
                ? TimeUnit.MINUTES.toMillis(portalCfg.mqttSessionTimeoutMinutes)
                : 0L;
        long expiresAt = timeoutMs > 0 ? System.currentTimeMillis() + timeoutMs : 0L;

        SseClientHandle handle = new SseClientHandle(sse, sink, effectiveFilter, expiresAt);
        for (Map.Entry<String, MqttBrokerConnectionConfig> entry : resolved.entrySet()) {
            String brokerId = entry.getKey();
            MqttBrokerConnectionConfig cfg = entry.getValue();
            MqttBrokerSession session = sessions.computeIfAbsent(brokerId,
                    id -> new MqttBrokerSession(id, cfg, portalCfg.mqttMaxPayloadBytes, this::createConnection));
            if (session != null) {
                session.addClient(handle);
            }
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

        MqttBrokerSession existing = sessions.get(brokerId);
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
     * Visible for testing: runs one maintenance cycle (heartbeats, timeouts, idle
     * teardown).
     */
    void runMaintenance() {
        long now = System.currentTimeMillis();
        for (Map.Entry<String, MqttBrokerSession> entry : sessions.entrySet()) {
            MqttBrokerSession session = entry.getValue();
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
        String configuredClientId = cfg.clientID;
        String clientId;
        if (configuredClientId != null && !configuredClientId.isBlank()) {
            clientId = configuredClientId.trim();
        } else {
            String rawPrefix = livePortalTile.getConfiguration().mqttClientIdPrefix;
            String prefix = !rawPrefix.isBlank() ? rawPrefix.trim() : "openhab-liveportal";
            clientId = prefix + "-" + UUID.randomUUID().toString().substring(0, 8);
        }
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
        if (cfg.protocol == Protocol.WEBSOCKETS) {
            if (!cfg.webSocketPath.isBlank()) {
                conn.setWebSocketPath(cfg.webSocketPath);
            }
            if (!cfg.webSocketSubprotocol.isBlank()) {
                conn.setWebSocketSubprotocol(cfg.webSocketSubprotocol);
            }
        }
        return conn;
    }

    Optional<MqttBrokerConnectionConfig> resolveBrokerConfig(String brokerId) {
        LivePortalConfiguration portalCfg = livePortalTile.getConfiguration();
        if (brokerId.startsWith(SETTINGS_BROKER_PREFIX)) {
            String idxStr = brokerId.substring(SETTINGS_BROKER_PREFIX.length());
            try {
                int idx = Integer.parseInt(idxStr);
                List<String> brokerSpecs = portalCfg.mqttBrokers;
                if (idx >= 0 && idx < brokerSpecs.size()) {
                    MqttBrokerUriParser.ParsedBrokerSpec parsed = MqttBrokerUriParser.parse(brokerSpecs.get(idx),
                            portalCfg.defaultMqttTopicFilter);
                    return parsed != null ? Optional.of(parsed.config) : Optional.empty();
                }
            } catch (NumberFormatException e) {
                return Optional.empty();
            }
            return Optional.empty();
        }
        if (brokerId.startsWith("thing:")) {
            if (!portalCfg.discoverMqttBrokerThings) {
                return Optional.empty();
            }
            String uid = brokerId.substring("thing:".length());
            for (Thing thing : thingRegistry.getAll()) {
                if (thing.getUID().getAsString().equals(uid)) {
                    MqttBrokerConnectionConfig thingCfg = resolveThingBrokerConfig(thing);
                    if (thingCfg != null) {
                        // Never reuse the mqtt:broker Thing's own clientID so we never kick it off the broker
                        thingCfg.clientID = null;
                    }
                    return Optional.ofNullable(thingCfg);
                }
            }
            return Optional.empty();
        }
        LivePortalMqttBrokerService custom = dedicatedBrokers.get(brokerId);
        if (custom != null) {
            LivePortalMqttBrokerConfig cfg = custom.getConfiguration();
            if (!cfg.host.isBlank()) {
                return Optional.of(cfg.toConnectionConfig(null));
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

    static boolean topicMatchesFilter(String topic, String filter) {
        return MqttTopicMatcher.matches(topic, filter);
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
