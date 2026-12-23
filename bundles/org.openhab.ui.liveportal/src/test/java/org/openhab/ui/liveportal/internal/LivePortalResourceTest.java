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
package org.openhab.ui.liveportal.internal;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Map;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.junit.jupiter.api.Test;
import org.openhab.ui.liveportal.internal.rest.LivePortalResource;
import org.openhab.ui.liveportal.internal.rest.LivePortalResource.ConfigResponseDTO;

import jakarta.ws.rs.core.Response;

/**
 * Unit tests for {@link LivePortalResource}.
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
public class LivePortalResourceTest {

    @Test
    public void testGetConfigReturnsExpectedDto() {
        LivePortalTile tile = new LivePortalTile(null,
                Map.of("defaultTab", "semantic", "enableEventsMonitor", false, "enableLogViewer", true));
        LivePortalResource resource = new LivePortalResource(tile);

        Response response = resource.getConfig();
        assertEquals(200, response.getStatus());
        Object entity = response.getEntity();
        assertInstanceOf(ConfigResponseDTO.class, entity);

        ConfigResponseDTO dto = (ConfigResponseDTO) entity;
        assertEquals("semantic", dto.defaultTab);
        assertFalse(dto.enableEventsMonitor);
        assertTrue(dto.enableLogViewer);
        assertEquals("dev", dto.version);
    }
}
