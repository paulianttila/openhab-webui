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

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.junit.jupiter.api.Test;
import org.openhab.core.config.core.Configuration;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnection;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnectionConfig;
import org.openhab.core.io.transport.mqtt.MqttConnectionState;
import org.openhab.core.thing.Thing;
import org.openhab.core.thing.ThingRegistry;
import org.openhab.core.thing.ThingTypeUID;
import org.openhab.core.thing.ThingUID;
import org.openhab.ui.liveportal.internal.LivePortalTile;
import org.openhab.ui.liveportal.internal.mqtt.MqttProxyService.BrokerInfoDTO;
import org.osgi.framework.Constants;

import jakarta.ws.rs.sse.OutboundSseEvent;
import jakarta.ws.rs.sse.Sse;
import jakarta.ws.rs.sse.SseEventSink;

/**
 * Unit tests for {@link MqttProxyService}.
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
public class MqttProxyServiceTest {

    @Test
    public void testTopicMatchesFilter() {
        assertTrue(MqttProxyService.topicMatchesFilter("home/kitchen/temp", "#"));
        assertTrue(MqttProxyService.topicMatchesFilter("home/kitchen/temp", "home/+/temp"));
        assertTrue(MqttProxyService.topicMatchesFilter("home/kitchen/temp", "home/#"));
        assertFalse(MqttProxyService.topicMatchesFilter("home/kitchen/temp", "office/+/temp"));
        assertFalse(MqttProxyService.topicMatchesFilter("home/kitchen/temp", "home/+"));
    }

    @Test
    public void testListBrokersCombinesThingsAndMultipleDedicatedBrokers() {
        ThingRegistry thingRegistry = mock(ThingRegistry.class);
        Thing brokerThing = mock(Thing.class);
        when(brokerThing.getThingTypeUID()).thenReturn(new ThingTypeUID("mqtt", "broker"));
        when(brokerThing.getUID()).thenReturn(new ThingUID("mqtt", "broker", "home"));
        when(brokerThing.getLabel()).thenReturn("Home Mosquitto");
        when(brokerThing.getConfiguration()).thenReturn(new Configuration(Map.of("host", "192.168.1.10", "port", 1883,
                "secure", false, "username", "admin", "password", "supersecret")));
        when(thingRegistry.getAll()).thenReturn(List.of(brokerThing));

        LivePortalTile tile = new LivePortalTile(null, null);
        MqttProxyService service = new MqttProxyService(thingRegistry, tile);
        try {
            service.addDedicatedBroker(new LivePortalMqttBrokerService(Map.of(Constants.SERVICE_PID, "broker-lab",
                    "name", "Lab Broker", "host", "10.0.0.5", "port", 8883, "secure", true, "password", "labsecret")));
            service.addDedicatedBroker(new LivePortalMqttBrokerService(
                    Map.of(Constants.SERVICE_PID, "broker-iot", "name", "IoT Broker", "host", "10.0.0.6")));

            List<BrokerInfoDTO> brokers = service.listBrokers();
            assertEquals(3, brokers.size());
            assertTrue(brokers.stream().anyMatch(b -> "thing:mqtt:broker:home".equals(b.id) && "thing".equals(b.source)
                    && "192.168.1.10".equals(b.host)));
            assertTrue(brokers.stream().anyMatch(
                    b -> "custom:broker-lab".equals(b.id) && "custom".equals(b.source) && b.secure && b.port == 8883));
            assertTrue(brokers.stream().anyMatch(b -> "custom:broker-iot".equals(b.id) && b.port == 1883));
        } finally {
            service.deactivate();
        }
    }

    @Test
    public void testSubscribeStartsConnectionAndDeactivateStopsIt() {
        ThingRegistry thingRegistry = mock(ThingRegistry.class);
        when(thingRegistry.getAll()).thenReturn(List.of());
        LivePortalTile tile = new LivePortalTile(null, null);

        MqttBrokerConnection mockConn = mock(MqttBrokerConnection.class);
        when(mockConn.start()).thenReturn(CompletableFuture.completedFuture(true));
        when(mockConn.stop()).thenReturn(CompletableFuture.completedFuture(true));
        when(mockConn.connectionState()).thenReturn(MqttConnectionState.CONNECTED);
        when(mockConn.subscribe(anyString(), any())).thenReturn(CompletableFuture.completedFuture(true));

        MqttProxyService service = new MqttProxyService(thingRegistry, tile) {
            @Override
            protected MqttBrokerConnection createConnection(MqttBrokerConnectionConfig cfg) {
                return mockConn;
            }
        };

        try {
            service.addDedicatedBroker(new LivePortalMqttBrokerService(
                    Map.of(Constants.SERVICE_PID, "test-broker", "name", "Test", "host", "localhost")));

            Sse sse = mock(Sse.class);
            OutboundSseEvent.Builder builder = mock(OutboundSseEvent.Builder.class);
            OutboundSseEvent event = mock(OutboundSseEvent.class);
            when(sse.newEventBuilder()).thenReturn(builder);
            when(builder.name(anyString())).thenReturn(builder);
            when(builder.mediaType(any())).thenReturn(builder);
            when(builder.data(any())).thenReturn(builder);
            when(builder.build()).thenReturn(event);

            SseEventSink sink = mock(SseEventSink.class);
            when(sink.isClosed()).thenReturn(false);

            assertTrue(service.subscribe("custom:test-broker", "home/#", sse, sink));
            assertFalse(service.subscribe("custom:nonexistent", "#", sse, sink));
            verify(mockConn, times(1)).start();
        } finally {
            service.deactivate();
        }
        verify(mockConn, times(1)).stop();
    }
}
