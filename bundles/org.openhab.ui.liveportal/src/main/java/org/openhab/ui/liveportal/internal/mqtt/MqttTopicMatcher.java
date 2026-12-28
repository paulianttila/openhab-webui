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

/**
 * Matches concrete MQTT topics against MQTT wildcard subscription filters ({@code +} and {@code #}).
 *
 * @author Pauli Anttila - Initial contribution
 */
@NonNullByDefault
final class MqttTopicMatcher {

    private MqttTopicMatcher() {
    }

    /**
     * Checks whether a concrete MQTT topic matches an MQTT wildcard subscription filter ({@code +} / {@code #}).
     */
    static boolean matches(String topic, String filter) {
        if ("#".equals(filter) || topic.equals(filter)) {
            return true;
        }
        String[] topicLevels = topic.split("/", -1);
        String[] filterLevels = filter.split("/", -1);
        for (int i = 0; i < filterLevels.length; i++) {
            String f = filterLevels[i];
            if ("#".equals(f)) {
                return true;
            }
            if (i >= topicLevels.length) {
                return false;
            }
            if (!"+".equals(f) && !f.equals(topicLevels[i])) {
                return false;
            }
        }
        return topicLevels.length == filterLevels.length;
    }
}
