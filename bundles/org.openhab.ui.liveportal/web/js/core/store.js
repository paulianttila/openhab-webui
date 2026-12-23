/**
 * openHAB Reactive In-Memory State Store & Event Emitter
 */
import { OpenHabApi } from './api.js';
import { computeNumericDelta } from './diff.js';

const MAX_ITEM_HISTORY = 100;

class Store {
  constructor() {
    this.items = new Map();
    this.itemHistory = new Map();
    this.persistenceServices = [];
    this.persistenceItems = new Set();
    this.persistenceAuthRequired = false;
    this.serviceItemsMap = new Map();
    this.connectionStatus = 'connecting';
    this._listeners = new Map();
  }

  on(event, handler) {
    if (!this._listeners.has(event)) {
      this._listeners.set(event, new Set());
    }
    this._listeners.get(event).add(handler);
    return () => this.off(event, handler);
  }

  off(event, handler) {
    if (this._listeners.has(event)) {
      this._listeners.get(event).delete(handler);
    }
  }

  emit(event, data) {
    if (this._listeners.has(event)) {
      for (const handler of this._listeners.get(event)) {
        try {
          handler(data);
        } catch (err) {
          console.error(`Error in store event handler for '${event}':`, err);
        }
      }
    }
  }

  async loadItems() {
    try {
      const list = await OpenHabApi.getItems();
      this.items.clear();
      this.itemHistory.clear();
      const loadedAt = Date.now();
      for (const it of list) {
        if (typeof it.updateCount !== 'number') {
          it.updateCount = 0;
          it.lastUpdated = null;
        }
        this.items.set(it.name, it);
        this.itemHistory.set(it.name, [{
          timestamp: loadedAt,
          state: it.state,
          previousState: null,
          eventType: 'Initial',
          numericDelta: null,
          elapsedMs: null
        }]);
      }
      this.emit('itemsLoaded', this.items);
      return this.items;
    } catch (err) {
      console.error('Store.loadItems failed:', err);
      throw err;
    }
  }

  async loadPersistenceMeta() {
    try {
      this.persistenceServices = await OpenHabApi.getPersistenceServices();
      this.serviceItemsMap.clear();
      this.persistenceItems.clear();
      OpenHabApi.lastPersistenceAuthError = false;

      for (const s of this.persistenceServices) {
        if (!s.id) continue;
        try {
          const list = await OpenHabApi.getPersistenceItems(s.id);
          const itemNames = new Set(list.map(it => it.name).filter(Boolean));
          this.serviceItemsMap.set(s.id, itemNames);
          for (const name of itemNames) {
            this.persistenceItems.add(name);
          }
        } catch (e) {
          // ignore service error
        }
      }

      // Also query default items endpoint
      const defaultList = await OpenHabApi.getPersistenceItems();
      for (const it of defaultList) {
        if (it.name) this.persistenceItems.add(it.name);
      }

      this.persistenceAuthRequired = this.persistenceItems.size === 0 && Boolean(OpenHabApi.lastPersistenceAuthError);

      this.emit('persistenceLoaded', {
        services: this.persistenceServices,
        items: this.persistenceItems,
        serviceItemsMap: this.serviceItemsMap,
        authRequired: this.persistenceAuthRequired
      });
    } catch (err) {
      console.warn('Store.loadPersistenceMeta warning:', err);
    }
  }

  updateItemState(itemName, newState, countUpdate = true, eventType = 'ItemStateChangedEvent') {
    const it = this.items.get(itemName);
    if (it) {
      const now = Date.now();
      const prevState = it.state;
      it.state = newState;

      let history = this.itemHistory.get(itemName);
      if (!history) {
        history = [];
        this.itemHistory.set(itemName, history);
      }

      if (countUpdate) {
        it.updateCount = (it.updateCount || 0) + 1;
        const prevEntry = history.length > 0 ? history[history.length - 1] : null;
        const entry = {
          timestamp: now,
          state: newState,
          previousState: prevState,
          eventType,
          numericDelta: computeNumericDelta(prevState, newState),
          elapsedMs: prevEntry ? (now - prevEntry.timestamp) : null
        };
        history.push(entry);
        if (history.length > MAX_ITEM_HISTORY) {
          history.shift();
        }
        it.lastDelta = entry;
      } else if (history.length > 0) {
        // Refine latest entry with richer state representation (e.g. unit suffix)
        const latest = history[history.length - 1];
        latest.state = newState;
        latest.numericDelta = computeNumericDelta(latest.previousState, newState);
      }

      it.lastUpdated = now;
      this.emit('itemUpdated', it);
    }
  }

  getItemHistory(itemName) {
    return this.itemHistory.get(itemName) || [];
  }

  /**
   * Reset all item session update counters and history to initial snapshot
   */
  resetItemCounters() {
    const now = Date.now();
    for (const it of this.items.values()) {
      it.updateCount = 0;
      it.lastUpdated = null;
      it.lastDelta = null;
      this.itemHistory.set(it.name, [{
        timestamp: now,
        state: it.state,
        previousState: null,
        eventType: 'Initial',
        numericDelta: null,
        elapsedMs: null
      }]);
    }
    this.emit('itemCountersReset');
  }

  /**
   * Resolve all direct and indirect member items belonging to a Group item
   */
  getGroupMembers(groupName) {
    const groupItem = this.items.get(groupName);
    if (!groupItem) return [];

    if (Array.isArray(groupItem.members) && groupItem.members.length > 0) {
      return groupItem.members.map(m => typeof m === 'string' ? this.items.get(m) : m).filter(Boolean);
    }

    const members = [];
    for (const it of this.items.values()) {
      if (Array.isArray(it.groupNames) && it.groupNames.includes(groupName)) {
        members.push(it);
      }
    }
    return members;
  }

  setConnectionStatus(status) {
    this.connectionStatus = status;
    this.emit('connectionStatus', status);
  }

  getItem(name) {
    return this.items.get(name);
  }

  getAllItems() {
    return Array.from(this.items.values());
  }

  getActiveCount() {
    let count = 0;
    for (const it of this.items.values()) {
      if (it.state === 'ON' || (it.type.startsWith('Dimmer') && parseFloat(it.state) > 0)) {
        count++;
      }
    }
    return count;
  }
}

export const store = new Store();
export default store;
