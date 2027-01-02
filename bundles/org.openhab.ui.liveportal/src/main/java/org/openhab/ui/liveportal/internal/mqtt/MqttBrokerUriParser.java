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

import java.net.URI;
import java.net.URISyntaxException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.eclipse.jdt.annotation.Nullable;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnection.MqttVersion;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnection.Protocol;
import org.openhab.core.io.transport.mqtt.MqttBrokerConnectionConfig;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Parses custom MQTT broker URI specifications configured in Live Portal Add-on Settings.
 * Format:
 * {@code [Name|](mqtt|mqtts|ws|wss)://[user[:password]@]host[:port][/wsPath][?tls=true&hostnameValidated=false&clientId=id&topic=filter&version=5&keepAlive=60&wsSubprotocol=mqtt]}.
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
final class MqttBrokerUriParser {

    private static final Logger LOGGER = LoggerFactory.getLogger(MqttBrokerUriParser.class);

    private MqttBrokerUriParser() {
    }

    static @Nullable ParsedBrokerSpec parse(@Nullable String rawSpec, String fallbackTopicFilter) {
        if (rawSpec == null || rawSpec.isBlank()) {
            return null;
        }
        String trimmed = rawSpec.trim();
        String explicitName = null;
        String uriPart = trimmed;
        int pipeIdx = trimmed.indexOf('|');
        if (pipeIdx > 0 && !trimmed.substring(0, pipeIdx).contains("://")) {
            explicitName = trimmed.substring(0, pipeIdx).trim();
            uriPart = trimmed.substring(pipeIdx + 1).trim();
        }
        if (uriPart.isBlank()) {
            return null;
        }
        if (!uriPart.contains("://")) {
            uriPart = "mqtt://" + uriPart;
        }
        URI uri;
        try {
            uri = new URI(uriPart);
        } catch (URISyntaxException e) {
            LOGGER.warn("Ignoring invalid MQTT broker URI '{}': {}", explicitName != null ? explicitName : "",
                    e.getMessage());
            return null;
        }
        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            return null;
        }
        String scheme = uri.getScheme();
        boolean isWs = "ws".equalsIgnoreCase(scheme) || "wss".equalsIgnoreCase(scheme);
        boolean secure = "mqtts".equalsIgnoreCase(scheme) || "ssl".equalsIgnoreCase(scheme)
                || "tls".equalsIgnoreCase(scheme) || "wss".equalsIgnoreCase(scheme);
        int explicitPort = uri.getPort();

        MqttBrokerConnectionConfig cfg = new MqttBrokerConnectionConfig();
        cfg.host = host;
        cfg.protocol = isWs ? Protocol.WEBSOCKETS : Protocol.TCP;
        cfg.secure = secure;
        if (isWs && uri.getPath() != null && !uri.getPath().isBlank()) {
            cfg.webSocketPath = uri.getPath();
        }

        String userInfo = uri.getRawUserInfo();
        if (userInfo != null && !userInfo.isEmpty()) {
            int colonIdx = userInfo.indexOf(':');
            if (colonIdx >= 0) {
                cfg.username = URLDecoder.decode(userInfo.substring(0, colonIdx), StandardCharsets.UTF_8);
                cfg.password = URLDecoder.decode(userInfo.substring(colonIdx + 1), StandardCharsets.UTF_8);
            } else {
                cfg.username = URLDecoder.decode(userInfo, StandardCharsets.UTF_8);
            }
        }

        String topicFilter = fallbackTopicFilter;
        String rawQuery = uri.getRawQuery();
        if (rawQuery != null && !rawQuery.isBlank()) {
            for (String pair : rawQuery.split("&")) {
                int eqIdx = pair.indexOf('=');
                if (eqIdx <= 0) {
                    continue;
                }
                String key = URLDecoder.decode(pair.substring(0, eqIdx), StandardCharsets.UTF_8);
                String val = URLDecoder.decode(pair.substring(eqIdx + 1), StandardCharsets.UTF_8).trim();
                if (val.isEmpty()) {
                    continue;
                }
                if ("tls".equalsIgnoreCase(key) || "secure".equalsIgnoreCase(key)) {
                    cfg.secure = Boolean.parseBoolean(val);
                } else if ("hostnameValidated".equalsIgnoreCase(key)) {
                    cfg.hostnameValidated = Boolean.parseBoolean(val);
                } else if ("clientId".equalsIgnoreCase(key)) {
                    cfg.clientID = val;
                } else if ("topic".equalsIgnoreCase(key)) {
                    topicFilter = val;
                } else if ("version".equalsIgnoreCase(key) || "mqttVersion".equalsIgnoreCase(key)) {
                    if ("5".equals(val) || "5.0".equals(val) || "v5".equalsIgnoreCase(val)) {
                        cfg.mqttVersion = MqttVersion.V5;
                    } else if ("3".equals(val) || "3.1.1".equals(val) || "v3".equalsIgnoreCase(val)) {
                        cfg.mqttVersion = MqttVersion.V3;
                    }
                } else if ("keepAlive".equalsIgnoreCase(key)) {
                    try {
                        int seconds = Integer.parseInt(val);
                        if (seconds > 0) {
                            cfg.keepAlive = seconds;
                        }
                    } catch (NumberFormatException ignored) {
                        // ignore invalid keepAlive
                    }
                } else if ("wsSubprotocol".equalsIgnoreCase(key)) {
                    cfg.webSocketSubprotocol = val;
                }
            }
        }

        int defaultPort = isWs ? (cfg.secure ? 443 : 80) : (cfg.secure ? 8883 : 1883);
        cfg.port = explicitPort > 0 ? explicitPort : defaultPort;

        String displayName = (explicitName != null && !explicitName.isBlank()) ? explicitName : host;
        cfg.name = displayName;
        return new ParsedBrokerSpec(displayName, cfg, topicFilter);
    }

    static final class ParsedBrokerSpec {
        final String name;
        final MqttBrokerConnectionConfig config;
        final String defaultTopicFilter;

        ParsedBrokerSpec(String name, MqttBrokerConnectionConfig config, String defaultTopicFilter) {
            this.name = name;
            this.config = config;
            this.defaultTopicFilter = defaultTopicFilter;
        }
    }
}
