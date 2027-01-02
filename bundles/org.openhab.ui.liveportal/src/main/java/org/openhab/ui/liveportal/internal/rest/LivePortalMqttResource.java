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

import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.eclipse.jdt.annotation.Nullable;
import org.openhab.core.auth.Role;
import org.openhab.core.io.rest.RESTConstants;
import org.openhab.core.io.rest.RESTResource;
import org.openhab.ui.liveportal.internal.LivePortalTile;
import org.openhab.ui.liveportal.internal.mqtt.MqttProxyService;
import org.openhab.ui.liveportal.internal.mqtt.MqttProxyService.BrokerInfoDTO;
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
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.annotation.security.RolesAllowed;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.Response.Status;
import jakarta.ws.rs.sse.Sse;
import jakarta.ws.rs.sse.SseEventSink;

/**
 * Admin-only REST &amp; SSE endpoints for the server-side multi-broker MQTT proxy.
 *
 * @author Pauli Anttila - Initial contribution
 */
@Component(service = RESTResource.class)
@JakartarsResource
@JakartarsName(LivePortalMqttResource.PATH_MQTT)
@JakartarsApplicationSelect("(" + JakartarsWhiteboardConstants.JAKARTA_RS_NAME + "=" + RESTConstants.JAX_RS_NAME + ")")
@JSONRequired
@Path(LivePortalMqttResource.PATH_MQTT)
@RolesAllowed({ Role.ADMIN })
@Tag(name = LivePortalMqttResource.PATH_MQTT)
@NonNullByDefault
public class LivePortalMqttResource implements RESTResource {

    public static final String PATH_MQTT = "ui/liveportal/mqtt";
    private static final String X_ACCEL_BUFFERING_HEADER = "X-Accel-Buffering";

    private final Logger logger = LoggerFactory.getLogger(LivePortalMqttResource.class);
    private final LivePortalTile livePortalTile;
    private final AtomicReference<@Nullable MqttProxyService> mqttProxyService = new AtomicReference<>();

    @Activate
    public LivePortalMqttResource(@Reference LivePortalTile livePortalTile) {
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
    @Path("/brokers")
    @Produces(MediaType.APPLICATION_JSON)
    @Operation(summary = "Lists configured MQTT brokers available to Live Portal (no credentials).", responses = {
            @ApiResponse(responseCode = "200", description = "OK"),
            @ApiResponse(responseCode = "403", description = "MQTT monitor disabled or admin role required"),
            @ApiResponse(responseCode = "503", description = "MQTT transport feature not installed") })
    public Response listBrokers() {
        if (!livePortalTile.getConfiguration().enableMqttMonitor) {
            return Response.status(Status.FORBIDDEN).entity(Map.of("error", "MQTT monitor is disabled")).build();
        }
        MqttProxyService proxy = this.mqttProxyService.get();
        if (proxy == null) {
            return Response.status(Status.SERVICE_UNAVAILABLE)
                    .entity(Map.of("error", "MQTT transport feature (openhab-core-io-transport-mqtt) is not installed"))
                    .build();
        }
        List<BrokerInfoDTO> brokers = proxy.listBrokers();
        return Response.ok(brokers).build();
    }

    @GET
    @Path("/events")
    @Produces(MediaType.SERVER_SENT_EVENTS)
    @Operation(summary = "Opens a multiplexed SSE stream of MQTT messages across one or more configured brokers.", responses = {
            @ApiResponse(responseCode = "200", description = "OK"),
            @ApiResponse(responseCode = "400", description = "At least one broker parameter is required"),
            @ApiResponse(responseCode = "403", description = "MQTT monitor disabled"),
            @ApiResponse(responseCode = "404", description = "No matching brokers found"),
            @ApiResponse(responseCode = "503", description = "MQTT transport feature not installed") })
    public void streamMultiplexedEvents(
            @QueryParam("broker") @Parameter(description = "Broker IDs (repeatable)") @Nullable List<String> brokerIds,
            @QueryParam("topic") @Nullable String topicFilter, @Context Sse sse, @Context SseEventSink sink,
            @Context HttpServletResponse response) {
        if (!livePortalTile.getConfiguration().enableMqttMonitor) {
            response.setStatus(Status.FORBIDDEN.getStatusCode());
            sink.close();
            return;
        }
        MqttProxyService proxy = this.mqttProxyService.get();
        if (proxy == null) {
            response.setStatus(Status.SERVICE_UNAVAILABLE.getStatusCode());
            sink.close();
            return;
        }
        if (brokerIds == null || brokerIds.isEmpty()) {
            response.setStatus(Status.BAD_REQUEST.getStatusCode());
            sink.close();
            return;
        }
        boolean anyValid = brokerIds.stream().anyMatch(proxy::hasBroker);
        if (!anyValid) {
            response.setStatus(Status.NOT_FOUND.getStatusCode());
            sink.close();
            return;
        }
        response.addHeader(X_ACCEL_BUFFERING_HEADER, "no");
        response.addHeader(HttpHeaders.CONTENT_ENCODING, "identity");
        response.setContentType(MediaType.SERVER_SENT_EVENTS);
        try {
            response.flushBuffer();
        } catch (IOException e) {
            logger.trace("flush buffer failed", e);
        }

        if (!proxy.subscribeMany(brokerIds, topicFilter, sse, sink)) {
            sink.close();
        }
    }

    @GET
    @Path("/brokers/{brokerId}/events")
    @Produces(MediaType.SERVER_SENT_EVENTS)
    @Operation(summary = "Opens an SSE stream of MQTT messages for a configured broker.", responses = {
            @ApiResponse(responseCode = "200", description = "OK"),
            @ApiResponse(responseCode = "403", description = "MQTT monitor disabled"),
            @ApiResponse(responseCode = "404", description = "Broker not found"),
            @ApiResponse(responseCode = "503", description = "MQTT transport feature not installed") })
    public void streamEvents(@PathParam("brokerId") @Parameter(description = "Broker ID") String brokerId,
            @QueryParam("topic") @Nullable String topicFilter, @Context Sse sse, @Context SseEventSink sink,
            @Context HttpServletResponse response) {
        if (!livePortalTile.getConfiguration().enableMqttMonitor) {
            response.setStatus(Status.FORBIDDEN.getStatusCode());
            sink.close();
            return;
        }
        MqttProxyService proxy = this.mqttProxyService.get();
        if (proxy == null) {
            response.setStatus(Status.SERVICE_UNAVAILABLE.getStatusCode());
            sink.close();
            return;
        }
        if (!proxy.hasBroker(brokerId)) {
            response.setStatus(Status.NOT_FOUND.getStatusCode());
            sink.close();
            return;
        }
        response.addHeader(X_ACCEL_BUFFERING_HEADER, "no");
        response.addHeader(HttpHeaders.CONTENT_ENCODING, "identity");
        response.setContentType(MediaType.SERVER_SENT_EVENTS);
        try {
            response.flushBuffer();
        } catch (IOException e) {
            logger.trace("flush buffer failed", e);
        }

        if (!proxy.subscribe(brokerId, topicFilter, sse, sink)) {
            sink.close();
        }
    }

    @POST
    @Path("/brokers/{brokerId}/publish")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    @Operation(summary = "Publishes an MQTT message via the specified configured broker.", responses = {
            @ApiResponse(responseCode = "200", description = "Published"),
            @ApiResponse(responseCode = "400", description = "Invalid topic"),
            @ApiResponse(responseCode = "403", description = "MQTT monitor disabled"),
            @ApiResponse(responseCode = "502", description = "Broker publish failed"),
            @ApiResponse(responseCode = "503", description = "MQTT transport feature not installed") })
    public Response publish(@PathParam("brokerId") String brokerId, @Nullable PublishRequestDTO request) {
        if (!livePortalTile.getConfiguration().enableMqttMonitor) {
            return Response.status(Status.FORBIDDEN).entity(Map.of("error", "MQTT monitor is disabled")).build();
        }
        MqttProxyService proxy = this.mqttProxyService.get();
        if (proxy == null) {
            return Response.status(Status.SERVICE_UNAVAILABLE)
                    .entity(Map.of("error", "MQTT transport feature (openhab-core-io-transport-mqtt) is not installed"))
                    .build();
        }
        String topic = request != null ? request.topic : null;
        if (request == null || topic == null || topic.isBlank()) {
            return Response.status(Status.BAD_REQUEST).entity(Map.of("error", "Topic is required")).build();
        }
        String rawPayload = request.payload;
        String payload = rawPayload != null ? rawPayload : "";
        try {
            boolean published = Boolean.TRUE.equals(
                    proxy.publish(brokerId, topic, payload, request.qos, request.retain).get(10, TimeUnit.SECONDS));
            if (!published) {
                return Response.status(Status.BAD_GATEWAY).entity(Map.of("error", "Failed to publish message")).build();
            }
            return Response.ok(Map.of("status", "published", "topic", topic)).build();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            logger.warn("Interrupted while publishing MQTT message to '{}' on broker '{}'", topic, brokerId);
            return Response.status(Status.BAD_GATEWAY).entity(Map.of("error", "Publish interrupted")).build();
        } catch (Exception e) {
            logger.warn("Failed to publish MQTT message to '{}' on broker '{}': {}", topic, brokerId, e.getMessage());
            return Response.status(Status.BAD_GATEWAY).entity(Map.of("error", "Failed to publish message")).build();
        }
    }

    public static class PublishRequestDTO {
        public @Nullable String topic;
        public @Nullable String payload;
        public int qos = 0;
        public boolean retain = false;
    }
}
