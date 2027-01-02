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

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.openhab.core.config.core.Configuration;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnection;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnection.MqttVersion;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnection.Protocol;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnectionConfig;
import org.openhab.core.io.transport.mqtt.MqttConnectionState;
import org.openhab.core.thing.Thing;
import org.openhab.core.thing.ThingRegistry;
import org.openhab.core.thing.ThingTypeUID;
import org.openhab.core.thing.ThingUID;
import org.openhab.ui.liveportal.internal.LivePortalTile;
import org.openhab.ui.liveportal.internal.mqtt.MqttProxyService.BrokerInfoDTO;
import org.openhab.ui.liveportal.internal.mqtt.MqttProxyService.MqttMessageDTO;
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

    @Test
    public void testSubscribeManyMultiplexesMultipleBrokersOnSingleSink() {
        ThingRegistry thingRegistry = mock(ThingRegistry.class);
        when(thingRegistry.getAll()).thenReturn(List.of());
        LivePortalTile tile = new LivePortalTile(null, null);

        MqttBrokerConnection connA = mock(MqttBrokerConnection.class);
        when(connA.start()).thenReturn(CompletableFuture.completedFuture(true));
        when(connA.stop()).thenReturn(CompletableFuture.completedFuture(true));
        when(connA.connectionState()).thenReturn(MqttConnectionState.CONNECTED);
        when(connA.subscribe(anyString(), any())).thenReturn(CompletableFuture.completedFuture(true));

        MqttBrokerConnection connB = mock(MqttBrokerConnection.class);
        when(connB.start()).thenReturn(CompletableFuture.completedFuture(true));
        when(connB.stop()).thenReturn(CompletableFuture.completedFuture(true));
        when(connB.connectionState()).thenReturn(MqttConnectionState.CONNECTED);
        when(connB.subscribe(anyString(), any())).thenReturn(CompletableFuture.completedFuture(true));

        MqttProxyService service = new MqttProxyService(thingRegistry, tile) {
            @Override
            protected MqttBrokerConnection createConnection(MqttBrokerConnectionConfig cfg) {
                return "host-a".equals(cfg.host) ? connA : connB;
            }
        };

        try {
            service.addDedicatedBroker(new LivePortalMqttBrokerService(
                    Map.of(Constants.SERVICE_PID, "broker-a", "name", "Broker A", "host", "host-a")));
            service.addDedicatedBroker(new LivePortalMqttBrokerService(
                    Map.of(Constants.SERVICE_PID, "broker-b", "name", "Broker B", "host", "host-b")));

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
            when(sink.send(any())).thenReturn(CompletableFuture.completedFuture(null));

            assertTrue(service.subscribeMany(List.of("custom:broker-a", "custom:broker-b"), "#", sse, sink));
            verify(connA, times(1)).start();
            verify(connB, times(1)).start();

            // Simulate sink closed and run maintenance: both sessions should evict the client
            when(sink.isClosed()).thenReturn(true);
            service.runMaintenance();
            List<BrokerInfoDTO> brokers = service.listBrokers();
            assertTrue(brokers.stream().allMatch(b -> b.activeClients == 0));
        } finally {
            service.deactivate();
        }
        verify(connA, times(1)).stop();
        verify(connB, times(1)).stop();
    }

    @Test
    public void testSettingsMqttBrokersUriParsingAndThingClientIdIsolation() {
        ThingRegistry thingRegistry = mock(ThingRegistry.class);
        Thing brokerThing = mock(Thing.class);
        when(brokerThing.getThingTypeUID()).thenReturn(new ThingTypeUID("mqtt", "broker"));
        when(brokerThing.getUID()).thenReturn(new ThingUID("mqtt", "broker", "home"));
        when(brokerThing.getLabel()).thenReturn("Home Mosquitto");
        when(brokerThing.getConfiguration())
                .thenReturn(new Configuration(Map.of("host", "192.168.1.10", "clientID", "openhab-main-thing")));
        when(thingRegistry.getAll()).thenReturn(List.of(brokerThing));

        LivePortalTile tile = new LivePortalTile(null, Map.of("mqttBrokers", List.of(
                "Lab Broker|mqtts://labuser:lab%3Apass@10.0.0.5:8883?hostnameValidated=false&clientId=lab-cid&topic=lab/%23&version=5&keepAlive=45",
                "WS Broker|wss://ws.example.com/mqtt?wsSubprotocol=mqttv3.1",
                "TLS Override|mqtt://192.168.1.50?tls=true", "invalid://")));

        MqttProxyService service = new MqttProxyService(thingRegistry, tile);
        try {
            List<BrokerInfoDTO> brokers = service.listBrokers();
            assertEquals(4, brokers.size());

            BrokerInfoDTO lab = brokers.stream()
                    .filter(b -> (MqttProxyService.SETTINGS_BROKER_PREFIX + "0").equals(b.id)).findFirst()
                    .orElseThrow();
            assertEquals("Lab Broker", lab.name);
            assertEquals("10.0.0.5", lab.host);
            assertEquals(8883, lab.port);
            assertTrue(lab.secure);
            assertEquals("lab/#", lab.defaultTopicFilter);

            MqttBrokerConnectionConfig labCfg = service
                    .resolveBrokerConfig(MqttProxyService.SETTINGS_BROKER_PREFIX + "0").orElseThrow();
            assertEquals("labuser", labCfg.username);
            assertEquals("lab:pass", labCfg.password);
            assertEquals("lab-cid", labCfg.clientID);
            assertFalse(labCfg.hostnameValidated);
            assertEquals(MqttVersion.V5, labCfg.mqttVersion);
            assertEquals(45, labCfg.keepAlive);

            MqttBrokerConnectionConfig wsCfg = service
                    .resolveBrokerConfig(MqttProxyService.SETTINGS_BROKER_PREFIX + "1").orElseThrow();
            assertEquals(Protocol.WEBSOCKETS, wsCfg.protocol);
            assertTrue(wsCfg.secure);
            assertEquals(443, wsCfg.port);
            assertEquals("/mqtt", wsCfg.webSocketPath);
            assertEquals("mqttv3.1", wsCfg.webSocketSubprotocol);

            MqttBrokerConnectionConfig tlsOverrideCfg = service
                    .resolveBrokerConfig(MqttProxyService.SETTINGS_BROKER_PREFIX + "2").orElseThrow();
            assertTrue(tlsOverrideCfg.secure);
            assertEquals(8883, tlsOverrideCfg.port);

            // Thing-backed broker must NOT inherit the Thing's own clientID
            MqttBrokerConnectionConfig thingCfg = service.resolveBrokerConfig("thing:mqtt:broker:home").orElseThrow();
            assertNull(thingCfg.clientID);
        } finally {
            service.deactivate();
        }
    }

    @Test
    public void testBrokerSessionHandlesUtf8BinaryAndTruncation() {
        MqttBrokerConnection mockConn = mock(MqttBrokerConnection.class);
        when(mockConn.start()).thenReturn(CompletableFuture.completedFuture(true));
        when(mockConn.stop()).thenReturn(CompletableFuture.completedFuture(true));
        when(mockConn.connectionState()).thenReturn(MqttConnectionState.CONNECTED);
        when(mockConn.subscribe(anyString(), any())).thenReturn(CompletableFuture.completedFuture(true));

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
        when(sink.send(any())).thenReturn(CompletableFuture.completedFuture(null));

        MqttBrokerConnectionConfig cfg = new MqttBrokerConnectionConfig();
        cfg.host = "localhost";
        MqttBrokerSession session = new MqttBrokerSession("settings:0", cfg, 1024, c -> mockConn);
        try {
            session.addClient(new SseClientHandle(sse, sink, "home/#", 0L));

            // Matching UTF-8 message
            session.processMessage("home/temp", "21.5".getBytes(StandardCharsets.UTF_8));
            // Non-matching topic should be ignored
            session.processMessage("office/temp", "19.0".getBytes(StandardCharsets.UTF_8));
            // Invalid UTF-8 bytes should be Base64-encoded with binary=true
            session.processMessage("home/bin", new byte[] { (byte) 0xFF, (byte) 0xFE, 0x01 });
            // Oversized payload (> 1024 bytes) should be truncated
            session.processMessage("home/big", "a".repeat(1500).getBytes(StandardCharsets.UTF_8));

            ArgumentCaptor<Object> dataCaptor = ArgumentCaptor.forClass(Object.class);
            verify(builder, atLeast(4)).data(dataCaptor.capture());
            List<MqttMessageDTO> messages = dataCaptor.getAllValues().stream().filter(MqttMessageDTO.class::isInstance)
                    .map(MqttMessageDTO.class::cast).toList();
            assertEquals(3, messages.size());
            assertEquals("21.5", messages.get(0).payload);
            assertFalse(messages.get(0).binary);
            assertFalse(messages.get(0).truncated);

            assertTrue(messages.get(1).binary);
            assertFalse(messages.get(1).truncated);

            assertTrue(messages.get(2).truncated);
            assertEquals(1500, messages.get(2).size);
            assertEquals(1024, messages.get(2).payload.length());
        } finally {
            session.closeAll();
        }
    }
}
