/**
 * MQTT Message Publisher panel controller for the MQTT Monitor tab.
 */
import { OpenHabApi } from '../core/api.js';

export class MqttPublisher {
  constructor(mqttView) {
    this.mqttView = mqttView;
  }

  bindEvents() {
    const selPayloadType = document.getElementById('mqtt-pub-type');
    if (selPayloadType) {
      selPayloadType.addEventListener('change', (e) => this.handlePayloadTypeChange(e.target.value, true));
    }

    const btnCopyCurrent = document.getElementById('btn-copy-current-to-payload');
    if (btnCopyCurrent) {
      btnCopyCurrent.addEventListener('click', () => this.copyCurrentToPayload());
    }

    const btnFormatJson = document.getElementById('btn-format-json-payload');
    const inputPayload = document.getElementById('mqtt-pub-payload');
    const statusEl = document.getElementById('mqtt-pub-status');
    if (btnFormatJson && inputPayload) {
      btnFormatJson.addEventListener('click', () => {
        try {
          const val = inputPayload.value.trim();
          if (val) {
            inputPayload.value = JSON.stringify(JSON.parse(val), null, 2);
          }
        } catch (err) {
          this.showStatus(statusEl, 'Payload is not valid JSON: ' + err.message, false);
        }
      });
    }

    const pubForm = document.getElementById('mqtt-publish-form');
    if (pubForm) {
      pubForm.addEventListener('submit', (e) => {
        e.preventDefault();
        this.handlePublish();
      });
    }
  }

  handlePayloadTypeChange(type, setTemplateIfEmpty = false) {
    const inputPayload = document.getElementById('mqtt-pub-payload');
    const btnFormatJson = document.getElementById('btn-format-json-payload');

    if (btnFormatJson && btnFormatJson.style) {
      btnFormatJson.style.display = type === 'json' ? 'inline-block' : 'none';
    }
    if (!inputPayload) return;

    const placeholders = {
      json: '{\n  "state": "ON"\n}',
      plain: 'Enter plain text message...',
      number: 'e.g. 21.5 or 100',
      boolean: 'true or false',
      openhab: 'ON, OFF, OPEN, CLOSED, etc.'
    };
    inputPayload.placeholder = placeholders[type] || '';

    if (setTemplateIfEmpty && !inputPayload.value.trim()) {
      const templates = {
        json: '{\n  \n}',
        boolean: 'true',
        openhab: 'ON',
        number: '0',
        plain: ''
      };
      if (templates[type] !== undefined) {
        inputPayload.value = templates[type];
      }
    }
  }

  copyCurrentToPayload() {
    const view = this.mqttView;
    const pubBroker = document.getElementById('mqtt-pub-broker');
    const inputTopic = document.getElementById('mqtt-pub-topic');
    const inputPayload = document.getElementById('mqtt-pub-payload');
    const selType = document.getElementById('mqtt-pub-type');
    const btnCopyCurrent = document.getElementById('btn-copy-current-to-payload');
    const statusEl = document.getElementById('mqtt-pub-status');

    const parsedSel = view.parseTopicKey(view.selectedTopic);
    const brokerId = (pubBroker && pubBroker.value) || (parsedSel && parsedSel.brokerId) || '';
    const targetTopic = (inputTopic?.value.trim()) || (parsedSel && parsedSel.topic) || '';
    if (!targetTopic) {
      this.showStatus(statusEl, 'Select or enter a topic first', false);
      return;
    }

    const topicKey = brokerId ? view.makeTopicKey(brokerId, targetTopic) : view.selectedTopic;
    const latest = view.getLatestMessage(topicKey);
    if (!latest) {
      this.showStatus(statusEl, `No messages received yet for "${targetTopic}"`, false);
      return;
    }

    let payloadVal = latest.payload;
    let detectedType = 'plain';

    try {
      const parsed = JSON.parse(payloadVal);
      if (typeof parsed === 'object' && parsed !== null) {
        detectedType = 'json';
        payloadVal = JSON.stringify(parsed, null, 2);
      } else if (typeof parsed === 'number') {
        detectedType = 'number';
      } else if (typeof parsed === 'boolean') {
        detectedType = 'boolean';
      }
    } catch {
      const trimmed = payloadVal.trim();
      if (['ON', 'OFF', 'OPEN', 'CLOSED'].includes(trimmed)) {
        detectedType = 'openhab';
      } else if (trimmed === 'true' || trimmed === 'false') {
        detectedType = 'boolean';
      } else if (!isNaN(Number(trimmed)) && trimmed !== '') {
        detectedType = 'number';
      }
    }

    if (inputPayload) inputPayload.value = payloadVal;
    if (selType) {
      selType.value = detectedType;
      this.handlePayloadTypeChange(detectedType, false);
    }

    if (btnCopyCurrent) {
      const origHtml = btnCopyCurrent.innerHTML;
      btnCopyCurrent.textContent = 'Copied!';
      setTimeout(() => { btnCopyCurrent.innerHTML = origHtml; }, 1500);
    }

    this.showStatus(statusEl, `Copied latest payload from ${targetTopic}`, true);
  }

  handlePublish() {
    const view = this.mqttView;
    const pubBroker = document.getElementById('mqtt-pub-broker');
    const inputTopic = document.getElementById('mqtt-pub-topic');
    const inputQos = document.getElementById('mqtt-pub-qos');
    const chkRetain = document.getElementById('mqtt-pub-retain');
    const inputPayload = document.getElementById('mqtt-pub-payload');
    const statusEl = document.getElementById('mqtt-pub-status');
    const selType = document.getElementById('mqtt-pub-type');

    const parsedSel = view.parseTopicKey(view.selectedTopic);
    const targetBrokerId = (pubBroker && pubBroker.value)
      || (parsedSel && parsedSel.brokerId)
      || Array.from(view.selectedBrokers)[0]
      || Object.keys(view.profiles)[0];

    if (!targetBrokerId) {
      this.showStatus(statusEl, 'Error: No MQTT broker configured', false);
      return;
    }

    const topic = inputTopic.value.trim();
    if (!topic) {
      this.showStatus(statusEl, 'Error: Topic is required', false);
      return;
    }

    const payloadType = selType ? selType.value : 'plain';
    const payload = inputPayload.value;

    if (payload.trim()) {
      if (payloadType === 'json') {
        try {
          JSON.parse(payload);
        } catch (err) {
          this.showStatus(statusEl, 'Error: Payload is not valid JSON (' + err.message + ')', false);
          return;
        }
      } else if (payloadType === 'number') {
        if (isNaN(Number(payload.trim()))) {
          this.showStatus(statusEl, 'Error: Payload must be a valid number', false);
          return;
        }
      } else if (payloadType === 'boolean') {
        const lower = payload.trim().toLowerCase();
        if (lower !== 'true' && lower !== 'false') {
          this.showStatus(statusEl, 'Error: Payload must be "true" or "false"', false);
          return;
        }
      }
    }

    const qos = parseInt(inputQos.value, 10) || 0;
    const retain = Boolean(chkRetain && chkRetain.checked);

    OpenHabApi.publishMqttMessage(targetBrokerId, { topic, payload, qos, retain })
      .then(() => {
        this.showStatus(statusEl, `Published to ${view.getBrokerName(targetBrokerId)} → ${topic}`, true);
      })
      .catch((err) => {
        this.showStatus(statusEl, 'Failed to publish: ' + err.message, false);
      });
  }

  showStatus(el, msg, isSuccess) {
    if (!el) return;
    el.textContent = msg;
    el.className = 'mqtt-pub-status ' + (isSuccess ? 'success' : 'error');
    el.style.display = 'block';
    setTimeout(() => {
      el.style.display = 'none';
    }, 4000);
  }
}

export default MqttPublisher;
