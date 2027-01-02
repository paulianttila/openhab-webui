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

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.eclipse.jdt.annotation.Nullable;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnectionConfig;

/**
 * Configuration POJO for a dedicated Live Portal MQTT broker factory instance.
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
public class LivePortalMqttBrokerConfig {

    public String name = "";
    public String host = "";
    public @Nullable Integer port;
    public boolean secure = false;
    public @Nullable String username;
    public @Nullable String password;
    public @Nullable String clientId;
    public String defaultTopicFilter = "#";

    public MqttBrokerConnectionConfig toConnectionConfig(@Nullable String fallbackClientId) {
        MqttBrokerConnectionConfig cfg = new MqttBrokerConnectionConfig();
        cfg.name = name;
        cfg.host = host;
        Integer configuredPort = port;
        cfg.port = configuredPort != null ? configuredPort.intValue() : (secure ? 8883 : 1883);
        cfg.secure = secure;
        cfg.username = username;
        cfg.password = password;
        String configuredClientId = clientId;
        cfg.clientID = (configuredClientId != null && !configuredClientId.isBlank()) ? configuredClientId.trim()
                : fallbackClientId;
        return cfg;
    }
}
