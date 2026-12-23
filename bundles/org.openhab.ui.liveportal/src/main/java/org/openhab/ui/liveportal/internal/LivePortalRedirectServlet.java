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

import java.io.IOException;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.servlet.whiteboard.propertytypes.HttpWhiteboardServletPattern;

import jakarta.servlet.Servlet;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * Redirects {@code /liveportal} and {@code /liveportal/} using relative locations so reverse-proxy
 * subpath deployments (e.g. {@code /openhab/liveportal}) work transparently.
 *
 * @author Pauli Anttila - Initial contribution
 */
@Component(service = Servlet.class, immediate = true)
@HttpWhiteboardServletPattern({ LivePortalTile.RESOURCE_PATH, LivePortalTile.RESOURCE_PATH + "/" })
@NonNullByDefault
public class LivePortalRedirectServlet extends HttpServlet {

    private static final long serialVersionUID = 1L;

    @Override
    protected void doGet(@NonNullByDefault({}) HttpServletRequest req, @NonNullByDefault({}) HttpServletResponse resp)
            throws ServletException, IOException {
        String requestURI = req.getRequestURI();
        String target = (requestURI != null && requestURI.endsWith("/")) ? "index.html" : "liveportal/index.html";
        resp.setStatus(HttpServletResponse.SC_MOVED_TEMPORARILY);
        resp.setHeader("Location", target);
    }
}
