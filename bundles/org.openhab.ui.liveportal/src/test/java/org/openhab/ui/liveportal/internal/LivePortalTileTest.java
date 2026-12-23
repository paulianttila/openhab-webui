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

/**
 * Unit tests for {@link LivePortalTile}.
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
public class LivePortalTileTest {

    @Test
    public void testDefaultsAndTileMetadata() {
        LivePortalTile tile = new LivePortalTile(null, null);

        assertEquals("Live Portal", tile.getName());
        assertEquals("/liveportal/index.html", tile.getUrl());
        assertEquals("/liveportal/tile.svg", tile.getImageUrl());
        assertNull(tile.getOverlay());

        LivePortalConfiguration cfg = tile.getConfiguration();
        assertEquals("items", cfg.defaultTab);
        assertEquals("openhab", cfg.defaultTheme);
        assertTrue(cfg.enableEventsMonitor);
        assertTrue(cfg.enableLogViewer);
        assertTrue(cfg.enableMqttMonitor);
        assertTrue(cfg.discoverMqttBrokerThings);
        assertEquals(30, cfg.mqttSessionTimeoutMinutes);
    }

    @Test
    public void testModifiedUpdatesConfiguration() {
        LivePortalTile tile = new LivePortalTile(null,
                Map.of("defaultTab", "home", "defaultTheme", "midnight", "enableEventsMonitor", false,
                        "enableLogViewer", false, "enableMqttMonitor", false, "mqttSessionTimeoutMinutes", 15,
                        "osgi.http.whiteboard.resource.pattern", new String[] { "/liveportal/*" }));

        LivePortalConfiguration cfg = tile.getConfiguration();
        assertEquals("home", cfg.defaultTab);
        assertEquals("midnight", cfg.defaultTheme);
        assertFalse(cfg.enableEventsMonitor);
        assertFalse(cfg.enableLogViewer);
        assertFalse(cfg.enableMqttMonitor);
        assertEquals(15, cfg.mqttSessionTimeoutMinutes);
    }
}
