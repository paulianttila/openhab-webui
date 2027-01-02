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
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.eclipse.jdt.annotation.Nullable;
import org.openhab.core.config.core.ConfigParser;
import org.openhab.core.config.core.ConfigUtil;
import org.openhab.core.config.core.ConfigurableService;
import org.openhab.core.ui.tiles.Tile;
import org.osgi.framework.BundleContext;
import org.osgi.framework.Constants;
import org.osgi.service.component.annotations.Activate;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.ConfigurationPolicy;
import org.osgi.service.component.annotations.Deactivate;
import org.osgi.service.component.annotations.Modified;
import org.osgi.service.servlet.whiteboard.propertytypes.HttpWhiteboardResource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Registers the Live Portal launcher tile, static web resources, and add-on configuration.
 *
 * @author Pauli Anttila - Initial contribution
 */
@Component(service = { Tile.class,
        LivePortalTile.class }, immediate = true, configurationPid = LivePortalTile.CONFIG_PID, configurationPolicy = ConfigurationPolicy.OPTIONAL, property = Constants.SERVICE_PID
                + "=" + LivePortalTile.CONFIG_PID)
@ConfigurableService(category = "ui", label = "Live Portal UI", description_uri = "ui:liveportal")
@HttpWhiteboardResource(pattern = LivePortalTile.RESOURCE_PATH + "/*", prefix = "/web")
@NonNullByDefault
public class LivePortalTile implements Tile {

    public static final String CONFIG_PID = "org.openhab.ui.liveportal";
    public static final String RESOURCE_PATH = "/liveportal";

    private final Logger logger = LoggerFactory.getLogger(LivePortalTile.class);

    private volatile LivePortalConfiguration config = new LivePortalConfiguration();
    private volatile String bundleVersion = "dev";
    private final List<Runnable> configurationListeners = new CopyOnWriteArrayList<>();

    @Activate
    public LivePortalTile(@Nullable BundleContext bundleContext, @Nullable Map<String, @Nullable Object> properties) {
        if (bundleContext != null) {
            bundleVersion = bundleContext.getBundle().getVersion().toString();
        }
        updateConfiguration(properties);
        logger.info("Started Live Portal UI at {}", RESOURCE_PATH);
    }

    @Modified
    protected void modified(@Nullable Map<String, @Nullable Object> properties) {
        updateConfiguration(properties);
        logger.debug("Updated Live Portal UI configuration");
        for (Runnable listener : configurationListeners) {
            try {
                listener.run();
            } catch (RuntimeException e) {
                logger.debug("Error notifying configuration listener: {}", e.getMessage());
            }
        }
    }

    public void addConfigurationListener(Runnable listener) {
        configurationListeners.add(listener);
    }

    public void removeConfigurationListener(Runnable listener) {
        configurationListeners.remove(listener);
    }

    @Deactivate
    protected void deactivate() {
        logger.info("Stopped Live Portal UI");
    }

    private void updateConfiguration(@Nullable Map<String, @Nullable Object> properties) {
        if (properties == null || properties.isEmpty()) {
            this.config = new LivePortalConfiguration();
            return;
        }
        LivePortalConfiguration parsed;
        try {
            Map<String, @Nullable Object> resolved = ConfigUtil.resolveVariables(properties);
            parsed = ConfigParser.configurationAs(resolved, LivePortalConfiguration.class);
        } catch (IllegalArgumentException e) {
            logger.warn("Failed to resolve environment variables in Live Portal configuration: {}", e.getMessage());
            parsed = ConfigParser.configurationAs(properties, LivePortalConfiguration.class);
        }
        this.config = parsed != null ? parsed : new LivePortalConfiguration();
    }

    public LivePortalConfiguration getConfiguration() {
        return config;
    }

    public String getBundleVersion() {
        return bundleVersion;
    }

    @Override
    public String getName() {
        return "Live Portal";
    }

    @Override
    public String getUrl() {
        return RESOURCE_PATH + "/index.html";
    }

    @Override
    public @Nullable String getOverlay() {
        return null;
    }

    @Override
    public String getImageUrl() {
        return RESOURCE_PATH + "/tile.svg";
    }
}
