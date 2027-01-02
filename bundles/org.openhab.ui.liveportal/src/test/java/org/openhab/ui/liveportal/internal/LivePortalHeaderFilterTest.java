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

import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

import org.eclipse.jdt.annotation.NonNullByDefault;
import org.junit.jupiter.api.Test;

import jakarta.servlet.FilterChain;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * Unit tests for {@link LivePortalHeaderFilter}.
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
public class LivePortalHeaderFilterTest {

    @Test
    public void testSetsCacheAndSecurityHeaders() throws Exception {
        LivePortalHeaderFilter filter = new LivePortalHeaderFilter(null);
        HttpServletRequest req = mock(HttpServletRequest.class);
        HttpServletResponse resp = mock(HttpServletResponse.class);
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(req, resp, chain);

        verify(resp).setHeader("Cache-Control", "no-cache");
        verify(resp).setHeader("ETag", "W/\"dev\"");
        verify(resp).setHeader(eq("Content-Security-Policy"), anyString());
        verify(resp).setHeader("X-Content-Type-Options", "nosniff");
        verify(chain).doFilter(req, resp);
    }

    @Test
    public void testReturns304OnMatchingEtag() throws Exception {
        LivePortalHeaderFilter filter = new LivePortalHeaderFilter(null);
        HttpServletRequest req = mock(HttpServletRequest.class);
        HttpServletResponse resp = mock(HttpServletResponse.class);
        FilterChain chain = mock(FilterChain.class);
        when(req.getHeader("If-None-Match")).thenReturn("W/\"dev\"");

        filter.doFilter(req, resp, chain);

        verify(resp).setStatus(HttpServletResponse.SC_NOT_MODIFIED);
        verify(chain, never()).doFilter(req, resp);
    }
}
