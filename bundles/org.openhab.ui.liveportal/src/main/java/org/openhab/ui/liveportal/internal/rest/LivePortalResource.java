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

import java.util.concurrent.atomic.AtomicReference;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.eclipse.jdt.annotation.Nullable;
import org.openhab.core.auth.Role;
import org.openhab.core.io.rest.RESTConstants;
import org.openhab.core.io.rest.RESTResource;
import org.openhab.ui.liveportal.internal.LivePortalConfiguration;
import org.openhab.ui.liveportal.internal.LivePortalTile;
import org.openhab.ui.liveportal.internal.mqtt.MqttProxyService;
import org.osgi.service.component.annotations.Activate;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.component.annotations.Reference;
import org.osgi.service.component.annotations.ReferenceCardinality;
import org.osgi.service.component.annotations.ReferencePolicy;
import org.osgi.service.jakartars.whiteboard.JakartarsWhiteboardConstants;
import org.osgi.service.jakartars.whiteboard.propertytypes.JSONRequired;
import org.osgi.service.jakartars.whiteboard.propertytypes.JakartarsApplicationSelect;
import org.osgi.service.jakartars.whiteboard.propertytypes.JakartarsName;
import org.osgi.service.jakartars.whiteboard.propertytypes.JakartarsResource;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.annotation.security.RolesAllowed;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;

/**
 * Exposes non-secret Live Portal UI configuration to the frontend.
 *
 * @author Pauli Anttila - Initial contribution
 */
@Component(service = RESTResource.class)
@JakartarsResource
@JakartarsName(LivePortalResource.PATH_LIVEPORTAL)
@JakartarsApplicationSelect("(" + JakartarsWhiteboardConstants.JAKARTA_RS_NAME + "=" + RESTConstants.JAX_RS_NAME + ")")
@JSONRequired
@Path(LivePortalResource.PATH_LIVEPORTAL)
@Tag(name = LivePortalResource.PATH_LIVEPORTAL)
@NonNullByDefault
public class LivePortalResource implements RESTResource {

    public static final String PATH_LIVEPORTAL = "ui/liveportal";

    private final LivePortalTile livePortalTile;
    private final AtomicReference<@Nullable MqttProxyService> mqttProxyService = new AtomicReference<>();

    @Activate
    public LivePortalResource(@Reference LivePortalTile livePortalTile) {
        this.livePortalTile = livePortalTile;
    }

    @Reference(cardinality = ReferenceCardinality.OPTIONAL, policy = ReferencePolicy.DYNAMIC)
    public void setMqttProxyService(MqttProxyService mqttProxyService) {
        this.mqttProxyService.set(mqttProxyService);
    }

    public void unsetMqttProxyService(MqttProxyService mqttProxyService) {
        this.mqttProxyService.compareAndSet(mqttProxyService, null);
    }

    @GET
    @Path("/config")
    @RolesAllowed({ Role.USER, Role.ADMIN })
    @Produces(MediaType.APPLICATION_JSON)
    @Operation(summary = "Gets the Live Portal UI configuration.", responses = {
            @ApiResponse(responseCode = "200", description = "OK") })
    public Response getConfig() {
        LivePortalConfiguration cfg = livePortalTile.getConfiguration();
        boolean mqttAvailable = this.mqttProxyService.get() != null;
        ConfigResponseDTO dto = new ConfigResponseDTO(livePortalTile.getBundleVersion(), cfg, mqttAvailable);
        return Response.ok(dto).build();
    }

    public static class ConfigResponseDTO {
        public final String version;
        public final String defaultTab;
        public final String defaultTheme;
        public final String defaultStateFormat;
        public final int eventBufferLimit;
        public final int logTailLines;
        public final boolean enableEventsMonitor;
        public final boolean enableLogViewer;
        public final boolean enableMqttMonitor;
        public final boolean discoverMqttBrokerThings;
        public final String defaultMqttTopicFilter;
        public final int mqttMaxPayloadBytes;
        public final int mqttSessionTimeoutMinutes;

        public ConfigResponseDTO(String version, LivePortalConfiguration cfg, boolean mqttAvailable) {
            this.version = version;
            this.defaultTab = cfg.defaultTab;
            this.defaultTheme = cfg.defaultTheme;
            this.defaultStateFormat = cfg.defaultStateFormat;
            this.eventBufferLimit = cfg.eventBufferLimit;
            this.logTailLines = cfg.logTailLines;
            this.enableEventsMonitor = cfg.enableEventsMonitor;
            this.enableLogViewer = cfg.enableLogViewer;
            this.enableMqttMonitor = cfg.enableMqttMonitor && mqttAvailable;
            this.discoverMqttBrokerThings = cfg.discoverMqttBrokerThings;
            this.defaultMqttTopicFilter = cfg.defaultMqttTopicFilter;
            this.mqttMaxPayloadBytes = cfg.mqttMaxPayloadBytes;
            this.mqttSessionTimeoutMinutes = cfg.mqttSessionTimeoutMinutes;
        }
    }
}
