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
import org.eclipse.jdt.annotation.Nullable;
import org.osgi.framework.BundleContext;
import org.osgi.service.component.annotations.Activate;
import org.osgi.service.component.annotations.Component;
import org.osgi.service.servlet.whiteboard.propertytypes.HttpWhiteboardFilterPattern;

import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * Applies {@code Cache-Control: no-cache}, bundle-version {@code ETag} revalidation, and baseline
 * Content-Security-Policy headers to Live Portal static assets.
 *
 * @author Pauli Anttila - Initial contribution
 */
@Component(service = Filter.class, immediate = true)
@HttpWhiteboardFilterPattern(LivePortalTile.RESOURCE_PATH + "/*")
@NonNullByDefault
public class LivePortalHeaderFilter implements Filter {

    private static final String CSP_HEADER = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            + "img-src 'self' data:; connect-src 'self' ws: wss:; font-src 'self' data:; "
            + "object-src 'none'; base-uri 'self'; frame-ancestors 'self'";

    private final String etag;

    @Activate
    public LivePortalHeaderFilter(@Nullable BundleContext bundleContext) {
        String version = bundleContext != null
                ? bundleContext.getBundle().getVersion().toString() + "-" + bundleContext.getBundle().getLastModified()
                : "dev";
        this.etag = "W/\"" + version + "\"";
    }

    @Override
    public void doFilter(@NonNullByDefault({}) ServletRequest request, @NonNullByDefault({}) ServletResponse response,
            @NonNullByDefault({}) FilterChain chain) throws IOException, ServletException {
        if (request instanceof HttpServletRequest httpReq && response instanceof HttpServletResponse httpResp) {
            httpResp.setHeader("Cache-Control", "no-cache");
            httpResp.setHeader("ETag", etag);
            httpResp.setHeader("Content-Security-Policy", CSP_HEADER);
            httpResp.setHeader("X-Content-Type-Options", "nosniff");

            String ifNoneMatch = httpReq.getHeader("If-None-Match");
            if (matchesEtag(ifNoneMatch)) {
                httpResp.setStatus(HttpServletResponse.SC_NOT_MODIFIED);
                return;
            }
        }
        chain.doFilter(request, response);
    }

    private boolean matchesEtag(@Nullable String ifNoneMatch) {
        if (ifNoneMatch == null || ifNoneMatch.isBlank()) {
            return false;
        }
        String trimmed = ifNoneMatch.trim();
        if ("*".equals(trimmed) || etag.equals(trimmed)) {
            return true;
        }
        for (String candidate : trimmed.split(",")) {
            if (etag.equals(candidate.trim())) {
                return true;
            }
        }
        return false;
    }
}
