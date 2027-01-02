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

import java.util.List;

import org.eclipse.jdt.annotation.NonNullByDefault;

/**
 * Configuration POJO for the Live Portal UI add-on.
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
public class LivePortalConfiguration {

    public String defaultTab = "items";
    public String defaultTheme = "openhab";
    public String defaultStateFormat = "formatted";
    public int eventBufferLimit = 300;
    public int logTailLines = 150;
    public boolean enableEventsMonitor = true;
    public boolean enableLogViewer = true;
    public boolean enableMqttMonitor = true;
    public boolean discoverMqttBrokerThings = true;
    public String defaultMqttTopicFilter = "#";
    public int mqttMaxPayloadBytes = 32768;
    public int mqttSessionTimeoutMinutes = 30;
    public String mqttClientIdPrefix = "openhab-liveportal";
    public List<String> mqttBrokers = List.of();
}
