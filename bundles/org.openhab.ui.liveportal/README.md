# Live Portal UI

Live Portal UI is an openHAB UI add-on that provides a real-time operational dashboard and diagnostic console at `/liveportal`.

## Features

- **Items:** Live searchable table (default) and hierarchical **Explorer** (By Groups & Semantic Model) with type filters, update counters, formatted/raw toggle, type-aware value diff, session history & live graph, JSON view, and Send Command / Post State Update controls.
- **Semantic Model:** Browse items by Location, Equipment, Property, or Model Health.
- **Persistence Explorer:** Interactive Chart.js time-series graphs and data tables across configured persistence services with CSV/JSON export.
- **Live Event Stream:** Real-time `/rest/events` SSE feed with type filters, throughput/memory telemetry, pause/resume, and connect/disconnect controls.
- **Log Viewer:** Admin-authenticated live `/ws/logs` console with level filters, auto-scroll toggle, log export, and `/rest/logging` level manager.
- **MQTT Monitor (optional):** Admin-only server-side multi-broker MQTT inspector (topic tree, Raw/JSON/Diff/History Table/History Graph/Live Feed, and publisher) powered by `org.openhab.core.io.transport.mqtt`. Automatically hidden when the MQTT transport feature is not installed.
- **Main UI Theme Sync:** Automatically follows openHAB Main UI's Light/Dark mode and navbar bar style, plus an optional Midnight dark cyan preset.

## Configuration

Configure under **Settings → Add-on Settings → Live Portal UI** (service PID `org.openhab.ui.liveportal`):

| Parameter | Default | Description |
| --- | --- | --- |
| `defaultTab` | `items` | Default tab opened when launching Live Portal. |
| `defaultTheme` | `openhab` | Theme preset (`openhab` Auto Light/Dark or `midnight`). |
| `defaultStateFormat` | `formatted` | Initial item state display (`formatted` or `raw`). |
| `eventBufferLimit` | `300` | Maximum events retained in Live Event Stream. |
| `logTailLines` | `150` | Initial historical log lines requested from `/ws/logs`. |
| `enableEventsMonitor` | `true` | Show the Live Event Stream tab. |
| `enableLogViewer` | `true` | Show the Log Viewer tab and WS status badge. |
| `enableMqttMonitor` | `true` | Show the MQTT Monitor tab and enable MQTT proxy endpoints. |
| `discoverMqttBrokerThings` | `true` | Expose existing `mqtt:broker` Bridge Things in the MQTT Monitor. |
| `defaultMqttTopicFilter` | `#` | Default MQTT topic subscription filter. |
| `mqttMaxPayloadBytes` | `32768` | Maximum payload bytes forwarded per MQTT message over SSE. |
| `mqttSessionTimeoutMinutes` | `30` | Maximum unattended duration of an MQTT SSE session (`0` = unlimited). |

### Dedicated MQTT Brokers

In addition to discovered `mqtt:broker` Things, you can configure custom MQTT brokers directly under **Settings → Add-on Settings → Live Portal UI → Custom MQTT Brokers** using URI format (`[Name|](mqtt|mqtts|ws|wss)://[user[:password]@]host[:port][/wsPath][?params]`), or via OSGi factory PID `org.openhab.ui.liveportal.broker`. Values support `${ENV:VAR_NAME}` placeholders.

**Custom MQTT Broker URI examples:**
- Plain TCP: `Home|mqtt://192.168.1.10:1883` (or shorthand `192.168.1.10:1883`)
- TLS with credentials, custom Client ID, MQTT v5, and self-signed cert: `Lab|mqtts://user:${ENV:MQTT_PASS}@10.0.0.5:8883?hostnameValidated=false&clientId=liveportal-lab&version=5`
- WebSocket over TLS with custom topic filter (`#` URL-encoded as `%23`): `Cloud WS|wss://user:pass@broker.example.com/mqtt?topic=home/%23&keepAlive=60`
