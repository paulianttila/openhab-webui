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

import java.util.Map;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.openhab.ui.liveportal.internal.mqtt.MqttProxyService.MqttMessageDTO;

import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.sse.OutboundSseEvent;
import jakarta.ws.rs.sse.Sse;
import jakarta.ws.rs.sse.SseEventSink;

/**
 * Represents a single subscribed admin SSE client connected to one or more {@link MqttBrokerSession}s.
 * Thread-safe for multiplexed delivery across concurrent broker sessions sharing one {@link SseEventSink}.
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
final class SseClientHandle {

    private final Sse sse;
    private final SseEventSink sink;
    private final String topicFilter;
    private final long expiresAtMs;
    private long lastHeartbeatMs = 0L;

    SseClientHandle(Sse sse, SseEventSink sink, String topicFilter, long expiresAtMs) {
        this.sse = sse;
        this.sink = sink;
        this.topicFilter = topicFilter;
        this.expiresAtMs = expiresAtMs;
    }

    String getTopicFilter() {
        return topicFilter;
    }

    boolean isExpired(long now) {
        return expiresAtMs > 0L && now >= expiresAtMs;
    }

    boolean sendMessage(MqttMessageDTO dto) {
        return sendEvent("message", dto);
    }

    synchronized boolean sendHeartbeatIfDue(long now, int intervalSeconds) {
        if (sink.isClosed()) {
            return false;
        }
        long minGapMs = Math.max(1000L, intervalSeconds * 1000L - 1000L);
        if (lastHeartbeatMs > 0L && (now - lastHeartbeatMs) < minGapMs) {
            return true;
        }
        lastHeartbeatMs = now;
        return sendEvent("alive", Map.of("interval", intervalSeconds));
    }

    synchronized boolean sendEvent(String name, Object data) {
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

    synchronized void close() {
        try {
            if (!sink.isClosed()) {
                sink.close();
            }
        } catch (RuntimeException ignored) {
            // already closed
        }
    }
}
