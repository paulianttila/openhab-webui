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
import java.util.UUID;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.eclipse.jdt.annotation.Nullable;
import org.openhab.core.config.core.ConfigParser;
import org.openhab.core.config.core.ConfigUtil;
import org.openhab.core.config.core.ConfigurableService;
import org.osgi.framework.Constants;
import org.osgi.service.component.annotations.Activate;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.ConfigurationPolicy;
import org.osgi.service.component.annotations.Modified;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * OSGi factory component representing a dedicated MQTT broker configured on the openHAB side.
 * Multiple instances can be configured concurrently via {@code org.openhab.ui.liveportal.broker}
 * factory PIDs, with full {@code ${ENV:VAR_NAME}} credential substitution.
 *
 * @author Pauli Anttila - Initial contribution
 */
@Component(service = LivePortalMqttBrokerService.class, configurationPid = LivePortalMqttBrokerService.FACTORY_PID, configurationPolicy = ConfigurationPolicy.OPTIONAL)
@ConfigurableService(category = "ui", label = "Live Portal MQTT Broker", description_uri = "ui:liveportal:broker", factory = true)
@NonNullByDefault
public class LivePortalMqttBrokerService {

    public static final String FACTORY_PID = "org.openhab.ui.liveportal.broker";

    private final Logger logger = LoggerFactory.getLogger(LivePortalMqttBrokerService.class);

    private volatile String id = "custom:" + UUID.randomUUID().toString().substring(0, 8);
    private volatile LivePortalMqttBrokerConfig config = new LivePortalMqttBrokerConfig();

    @Activate
    public LivePortalMqttBrokerService(Map<String, @Nullable Object> properties) {
        update(properties);
    }

    @Modified
    protected void modified(Map<String, @Nullable Object> properties) {
        update(properties);
    }

    private void update(Map<String, @Nullable Object> properties) {
        Object pidObj = properties.get(Constants.SERVICE_PID);
        if (pidObj instanceof String pid && !pid.isBlank()) {
            this.id = "custom:" + pid;
        }
        LivePortalMqttBrokerConfig parsed;
        try {
            Map<String, @Nullable Object> resolved = ConfigUtil.resolveVariables(properties);
            parsed = ConfigParser.configurationAs(resolved, LivePortalMqttBrokerConfig.class);
        } catch (IllegalArgumentException e) {
            logger.warn("Failed to resolve environment variables in Live Portal MQTT broker config '{}': {}", id,
                    e.getMessage());
            parsed = ConfigParser.configurationAs(properties, LivePortalMqttBrokerConfig.class);
        }
        this.config = parsed != null ? parsed : new LivePortalMqttBrokerConfig();
    }

    public String getId() {
        return id;
    }

    public LivePortalMqttBrokerConfig getConfiguration() {
        return config;
    }
}
