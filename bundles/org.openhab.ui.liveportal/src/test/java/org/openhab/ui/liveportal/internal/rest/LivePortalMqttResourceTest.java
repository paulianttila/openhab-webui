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
package org.openhab.ui.liveportal.internal.rest;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.*;

import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.junit.jupiter.api.Test;
import org.openhab.ui.liveportal.internal.LivePortalTile;
import org.openhab.ui.liveportal.internal.mqtt.MqttProxyService;
import org.openhab.ui.liveportal.internal.rest.LivePortalMqttResource.PublishRequestDTO;

import jakarta.ws.rs.core.Response;

/**
 * Unit tests for {@link LivePortalMqttResource}.
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
public class LivePortalMqttResourceTest {

    @Test
    public void testListBrokersReturnsForbiddenWhenDisabled() {
        LivePortalTile tile = new LivePortalTile(null, Map.of("enableMqttMonitor", false));
        LivePortalMqttResource resource = new LivePortalMqttResource(tile);

        Response resp = resource.listBrokers();
        assertEquals(403, resp.getStatus());
    }

    @Test
    public void testListBrokersReturnsServiceUnavailableWhenTransportMissing() {
        LivePortalTile tile = new LivePortalTile(null, Map.of("enableMqttMonitor", true));
        LivePortalMqttResource resource = new LivePortalMqttResource(tile);

        Response resp = resource.listBrokers();
        assertEquals(503, resp.getStatus());
    }

    @Test
    public void testPublishValidatesTopicAndForwardsToProxy() {
        LivePortalTile tile = new LivePortalTile(null, Map.of("enableMqttMonitor", true));
        LivePortalMqttResource resource = new LivePortalMqttResource(tile);
        MqttProxyService proxy = mock(MqttProxyService.class);
        when(proxy.listBrokers()).thenReturn(List.of());
        when(proxy.publish("settings:0", "home/test", "ON", 1, true))
                .thenReturn(CompletableFuture.completedFuture(true));
        resource.setMqttProxyService(proxy);

        assertEquals(200, resource.listBrokers().getStatus());
        assertEquals(400, resource.publish("settings:0", new PublishRequestDTO()).getStatus());

        PublishRequestDTO req = new PublishRequestDTO();
        req.topic = "home/test";
        req.payload = "ON";
        req.qos = 1;
        req.retain = true;
        assertEquals(200, resource.publish("settings:0", req).getStatus());
        verify(proxy).publish("settings:0", "home/test", "ON", 1, true);
    }
}
