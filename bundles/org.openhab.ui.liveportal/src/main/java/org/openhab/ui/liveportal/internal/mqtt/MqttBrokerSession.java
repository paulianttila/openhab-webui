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
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.eclipse.jdt.annotation.Nullable;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnection;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnectionConfig;
import org.openhab.core.io.transport.mqtt.MqttConnectionState;
import org.openhab.core.io.transport.mqtt.MqttMessageSubscriber;
import org.openhab.ui.liveportal.internal.mqtt.MqttProxyService.MqttMessageDTO;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Manages an isolated on-demand {@link MqttBrokerConnection} and its subscribed {@link SseClientHandle}s
 * for a single MQTT broker.
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
final class MqttBrokerSession implements MqttMessageSubscriber {

    @FunctionalInterface
    interface ConnectionFactory {
        MqttBrokerConnection create(MqttBrokerConnectionConfig config);
    }

    private final Logger logger = LoggerFactory.getLogger(MqttBrokerSession.class);
    private final String brokerId;
    private final MqttBrokerConnectionConfig config;
    private final int maxPayloadBytes;
    private final ConnectionFactory connectionFactory;
    private final List<SseClientHandle> clients = new CopyOnWriteArrayList<>();
    private final Map<String, Boolean> subscribedFilters = new ConcurrentHashMap<>();
    private volatile @Nullable MqttBrokerConnection connection;
    private volatile long idleSinceMs = 0L;

    MqttBrokerSession(String brokerId, MqttBrokerConnectionConfig config, int maxPayloadBytes,
            ConnectionFactory connectionFactory) {
        this.brokerId = brokerId;
        this.config = config;
        this.maxPayloadBytes = Math.max(1024, maxPayloadBytes);
        this.connectionFactory = connectionFactory;
    }

    synchronized void addClient(SseClientHandle client) {
        idleSinceMs = 0L;
        clients.add(client);
        ensureConnectedAndSubscribed(client.getTopicFilter());
        client.sendEvent("status", Map.of("brokerId", brokerId, "state", isConnected() ? "connected" : "connecting",
                "topicFilter", client.getTopicFilter()));
    }

    private void ensureConnectedAndSubscribed(String topicFilter) {
        MqttBrokerConnection conn = this.connection;
        if (conn == null) {
            conn = connectionFactory.create(config);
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
            if (!MqttTopicMatcher.matches(topic, client.getTopicFilter())) {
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
            } else if (!client.sendHeartbeatIfDue(now, MqttProxyService.ALIVE_INTERVAL_SECONDS)) {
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
        return clients.isEmpty() && idleSinceMs > 0L && (now - idleSinceMs) >= MqttProxyService.IDLE_TEARDOWN_GRACE_MS;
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
