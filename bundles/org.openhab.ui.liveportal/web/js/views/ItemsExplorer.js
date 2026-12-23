/**
 * Items Hierarchical Explorer View (MQTT-style Split Pane)
 * Supports Groups (default) and Semantic Model hierarchies with live tree badges,
 * type-aware value diff, session history table, live graph, JSON, and inline Command/Update.
 */
import { OpenHabApi } from '../core/api.js';
import { buildSemanticModel } from '../core/semantic.js';
import {
  formatItemState,
  cleanItemLabel,
  escapeHtml,
  formatTimestamp,
  downloadFile,
  isItemColor,
  isItemDimmer,
  isItemRollershutter,
  getItemUnit,
  getItemCommandOptions,
  getItemStateOptions,
  COLOR_PRESETS,
  rgbHexToHsb,
  hsbToRgbHex
} from '../core/utils.js';
import { Icons } from '../core/icons.js';
import {
  parseNumericValue,
  formatSignedDelta,
  formatDuration,
  highlightJson,
  renderInlineDelta,
  renderValueDiffHtml
} from '../core/diff.js';

const STORAGE_HIERARCHY_MODE = 'openhab_portal_items_hierarchy_mode';

export class ItemsExplorer {
  constructor(store, itemsView) {
    this.store = store;
    this.itemsView = itemsView;

    const savedMode = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_HIERARCHY_MODE) : null;
    this.hierarchyMode = (savedMode === 'semantic' || savedMode === 'groups') ? savedMode : 'groups';
    this.expandedNodes = new Set();
    this.selectedNodeId = null;
    this.selectedItemName = null;
    this.selectedFolderNode = null;
    this.activeTab = 'state';
    this.diffCompareIndex = -2; // index from end (-2 = previous)
    this.commandMode = 'command'; // 'command' | 'update'
    this.chartInstance = null;
    this.treeRoots = [];
    this.nodeIndex = new Map(); // nodeId -> node
    this.itemToNodeIds = new Map(); // itemName -> Set<nodeId>
  }

  mount() {
    const modeSelect = document.getElementById('items-hierarchy-mode');
    if (modeSelect) {
      modeSelect.value = this.hierarchyMode;
      modeSelect.addEventListener('change', (e) => {
        this.hierarchyMode = e.target.value === 'semantic' ? 'semantic' : 'groups';
        try { localStorage.setItem(STORAGE_HIERARCHY_MODE, this.hierarchyMode); } catch (err) {}
        this.expandedNodes.clear();
        this.render(this.itemsView.getFilteredItems());
      });
    }

    const btnExpand = document.getElementById('btn-items-expand-tree');
    if (btnExpand) {
      btnExpand.addEventListener('click', () => {
        for (const [id, node] of this.nodeIndex.entries()) {
          if (node.children.length > 0) this.expandedNodes.add(id);
        }
        this.renderTreeDom();
      });
    }

    const btnCollapse = document.getElementById('btn-items-collapse-tree');
    if (btnCollapse) {
      btnCollapse.addEventListener('click', () => {
        this.expandedNodes.clear();
        this.renderTreeDom();
      });
    }

    const unselect = () => {
      this.selectedNodeId = null;
      this.selectedItemName = null;
      this.selectedFolderNode = null;
      this.renderTreeDom();
      this.renderInspector();
    };

    const btnReset = document.getElementById('btn-items-reset-tree');
    if (btnReset) btnReset.addEventListener('click', unselect);

    const btnUnselect = document.getElementById('btn-items-unselect');
    if (btnUnselect) btnUnselect.addEventListener('click', unselect);

    // Inspector tab pills
    const tabsBar = document.getElementById('items-inspector-tabs-bar');
    if (tabsBar) {
      tabsBar.addEventListener('click', (e) => {
        const pill = e.target.closest('[data-item-tab]');
        if (!pill) return;
        this.activeTab = pill.dataset.itemTab;
        tabsBar.querySelectorAll('[data-item-tab]').forEach(p => {
          const active = p === pill;
          p.classList.toggle('active', active);
          p.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        this.renderInspectorBody();
      });
    }

    const flashCopied = (btn, originalTitle) => {
      btn.innerHTML = Icons.check();
      btn.title = 'Copied!';
      btn.style.borderColor = 'var(--accent-emerald)';
      setTimeout(() => {
        btn.innerHTML = Icons.copy();
        btn.title = originalTitle;
        btn.style.borderColor = '';
      }, 1500);
    };

    const btnCopyName = document.getElementById('btn-items-copy-name');
    if (btnCopyName) {
      btnCopyName.addEventListener('click', () => {
        if (!this.selectedItemName) return;
        navigator.clipboard.writeText(this.selectedItemName).then(() => {
          flashCopied(btnCopyName, 'Copy item name');
        });
      });
    }

    const btnCopyState = document.getElementById('btn-items-copy-state');
    if (btnCopyState) {
      btnCopyState.addEventListener('click', () => {
        const item = this.selectedItemName ? this.store.getItem(this.selectedItemName) : null;
        if (!item) return;
        navigator.clipboard.writeText(String(item.state ?? '')).then(() => {
          flashCopied(btnCopyState, 'Copy current state');
        });
      });
    }

    const btnExportHistory = document.getElementById('btn-items-export-history');
    if (btnExportHistory) {
      btnExportHistory.addEventListener('click', () => {
        if (!this.selectedItemName) return;
        const history = this.store.getItemHistory(this.selectedItemName);
        const filename = `item-${this.selectedItemName}-history.json`;
        downloadFile(filename, JSON.stringify(history, null, 2), 'application/json');
      });
    }

    const btnOpenPersistence = document.getElementById('btn-items-open-persistence');
    if (btnOpenPersistence) {
      btnOpenPersistence.addEventListener('click', () => {
        if (this.selectedItemName && window.App && typeof window.App.openChartForItem === 'function') {
          window.App.openChartForItem(this.selectedItemName);
        }
      });
    }
  }

  // ==========================================================================
  // Hierarchy Builders (Groups & Semantic Model)
  // ==========================================================================
  render(filteredItems) {
    const allowedSet = new Set((filteredItems || []).map(it => it.name));
    this.nodeIndex.clear();
    this.itemToNodeIds.clear();

    if (this.hierarchyMode === 'semantic') {
      this.treeRoots = this.buildSemanticTree(allowedSet);
    } else {
      this.treeRoots = this.buildGroupsTree(allowedSet);
    }

    // Re-sync selected folder reference if one was selected
    if (this.selectedNodeId && this.nodeIndex.has(this.selectedNodeId)) {
      const n = this.nodeIndex.get(this.selectedNodeId);
      this.selectedFolderNode = n.isFolder ? n : null;
      this.selectedItemName = n.item ? n.item.name : null;
    }

    // Auto-expand top level when searching
    if (this.itemsView.searchQuery) {
      for (const [id, node] of this.nodeIndex.entries()) {
        if (node.children.length > 0) this.expandedNodes.add(id);
      }
    }

    this.renderTreeDom();
    this.renderInspector();
  }

  registerNode(node) {
    this.nodeIndex.set(node.id, node);
    if (node.item) {
      let set = this.itemToNodeIds.get(node.item.name);
      if (!set) {
        set = new Set();
        this.itemToNodeIds.set(node.item.name, set);
      }
      set.add(node.id);
    }
    return node;
  }

  buildGroupsTree(allowedSet) {
    const allItems = this.store.getAllItems();
    const groupsByName = new Map();
    const childrenByGroup = new Map();
    const ungrouped = [];

    for (const it of allItems) {
      if (it.type === 'Group') {
        groupsByName.set(it.name, it);
        if (!childrenByGroup.has(it.name)) childrenByGroup.set(it.name, []);
      }
    }

    for (const it of allItems) {
      const parents = Array.isArray(it.groupNames)
        ? it.groupNames.filter(g => groupsByName.has(g) && g !== it.name)
        : [];
      if (parents.length === 0) {
        if (it.type !== 'Group' && allowedSet.has(it.name)) {
          ungrouped.push(it);
        }
      } else {
        for (const p of parents) {
          childrenByGroup.get(p).push(it);
        }
      }
    }

    const rootGroups = [];
    for (const g of groupsByName.values()) {
      const parents = Array.isArray(g.groupNames)
        ? g.groupNames.filter(p => groupsByName.has(p) && p !== g.name)
        : [];
      if (parents.length === 0) rootGroups.push(g);
    }
    rootGroups.sort((a, b) => a.name.localeCompare(b.name));

    const buildGroupNode = (groupItem, pathPrefix, visited) => {
      if (visited.has(groupItem.name)) return null;
      const nextVisited = new Set(visited);
      nextVisited.add(groupItem.name);

      const nodeId = `grp:${pathPrefix}/${groupItem.name}`;
      const rawChildren = (childrenByGroup.get(groupItem.name) || [])
        .slice()
        .sort((a, b) => {
          if ((a.type === 'Group') !== (b.type === 'Group')) return a.type === 'Group' ? -1 : 1;
          return a.name.localeCompare(b.name);
        });

      const childNodes = [];
      for (const child of rawChildren) {
        if (child.type === 'Group') {
          const sub = buildGroupNode(child, `${pathPrefix}/${groupItem.name}`, nextVisited);
          if (sub) childNodes.push(sub);
        } else if (allowedSet.has(child.name)) {
          childNodes.push(this.registerNode({
            id: `itm:${pathPrefix}/${groupItem.name}/${child.name}`,
            name: child.name,
            label: cleanItemLabel(child.label) || child.name,
            icon: this.getItemIcon(child),
            isFolder: false,
            item: child,
            children: []
          }));
        }
      }

      const selfMatches = allowedSet.has(groupItem.name);
      if (childNodes.length === 0 && !selfMatches) return null;

      return this.registerNode({
        id: nodeId,
        name: groupItem.name,
        label: cleanItemLabel(groupItem.label) || groupItem.name,
        icon: '📁',
        isFolder: true,
        item: groupItem,
        children: childNodes
      });
    };

    const roots = [];
    for (const rg of rootGroups) {
      const node = buildGroupNode(rg, '', new Set());
      if (node) roots.push(node);
    }

    if (ungrouped.length > 0) {
      ungrouped.sort((a, b) => a.name.localeCompare(b.name));
      const leafNodes = ungrouped.map(it => this.registerNode({
        id: `itm:ungrouped/${it.name}`,
        name: it.name,
        label: cleanItemLabel(it.label) || it.name,
        icon: this.getItemIcon(it),
        isFolder: false,
        item: it,
        children: []
      }));
      roots.push(this.registerNode({
        id: 'grp:__ungrouped__',
        name: '(Ungrouped)',
        label: 'Ungrouped Items',
        icon: '🗂️',
        isFolder: true,
        item: null,
        children: leafNodes
      }));
    }

    return roots;
  }

  buildSemanticTree(allowedSet) {
    const model = buildSemanticModel(this.store.items);
    const roots = [];

    const buildEquipmentNode = (eqNode, prefix) => {
      const eqItem = eqNode.item;
      const pointNodes = (eqNode.points || [])
        .filter(p => allowedSet.has(p.item.name))
        .sort((a, b) => a.item.name.localeCompare(b.item.name))
        .map(p => this.registerNode({
          id: `sem:${prefix}/${eqItem.name}/${p.item.name}`,
          name: p.item.name,
          label: cleanItemLabel(p.item.label) || p.item.name,
          icon: this.getItemIcon(p.item),
          isFolder: false,
          item: p.item,
          children: []
        }));
      if (pointNodes.length === 0 && !allowedSet.has(eqItem.name)) return null;
      return this.registerNode({
        id: `sem:${prefix}/${eqItem.name}`,
        name: eqItem.name,
        label: cleanItemLabel(eqItem.label) || eqItem.name,
        icon: '📦',
        isFolder: true,
        item: eqItem,
        children: pointNodes
      });
    };

    const buildLocationNode = (locNode, prefix) => {
      const locItem = locNode.item;
      const nextPrefix = `${prefix}/${locItem.name}`;
      const children = [];

      for (const sub of (locNode.subLocations || []).slice().sort((a, b) => a.item.name.localeCompare(b.item.name))) {
        const subNode = buildLocationNode(sub, nextPrefix);
        if (subNode) children.push(subNode);
      }
      for (const eq of (locNode.equipment || []).slice().sort((a, b) => a.item.name.localeCompare(b.item.name))) {
        const eqN = buildEquipmentNode(eq, nextPrefix);
        if (eqN) children.push(eqN);
      }
      for (const pt of (locNode.directPoints || []).filter(p => allowedSet.has(p.item.name)).sort((a, b) => a.item.name.localeCompare(b.item.name))) {
        children.push(this.registerNode({
          id: `sem:${nextPrefix}/${pt.item.name}`,
          name: pt.item.name,
          label: cleanItemLabel(pt.item.label) || pt.item.name,
          icon: this.getItemIcon(pt.item),
          isFolder: false,
          item: pt.item,
          children: []
        }));
      }

      if (children.length === 0 && !allowedSet.has(locItem.name)) return null;
      return this.registerNode({
        id: `sem:${nextPrefix}`,
        name: locItem.name,
        label: cleanItemLabel(locItem.label) || locItem.name,
        icon: '📍',
        isFolder: true,
        item: locItem,
        children
      });
    };

    for (const loc of (model.rootLocations || []).slice().sort((a, b) => a.item.name.localeCompare(b.item.name))) {
      const n = buildLocationNode(loc, '');
      if (n) roots.push(n);
    }

    const nonSemantic = (model.untaggedItems || [])
      .filter(it => allowedSet.has(it.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (nonSemantic.length > 0) {
      const leaves = nonSemantic.map(it => this.registerNode({
        id: `sem:__unassigned__/${it.name}`,
        name: it.name,
        label: cleanItemLabel(it.label) || it.name,
        icon: this.getItemIcon(it),
        isFolder: false,
        item: it,
        children: []
      }));
      roots.push(this.registerNode({
        id: 'sem:__unassigned__',
        name: '(Non-Semantic)',
        label: 'Non-Semantic Items',
        icon: '🗂️',
        isFolder: true,
        item: null,
        children: leaves
      }));
    }

    return roots;
  }

  getItemIcon(item) {
    if (!item) return '•';
    const t = item.type || '';
    if (t === 'Switch') return '🔘';
    if (t === 'Dimmer') return '💡';
    if (t === 'Color') return '🎨';
    if (t.startsWith('Number')) return '🔢';
    if (t === 'Contact') return '🚪';
    if (t === 'DateTime') return '🕒';
    if (t === 'Rollershutter') return '🪟';
    if (t === 'Group') return '📁';
    return '🏷️';
  }

  countDescendants(node) {
    if (!node.isFolder) return 1;
    let total = 0;
    for (const c of node.children) {
      total += this.countDescendants(c);
    }
    return total;
  }

  collectDescendantItems(node, out = []) {
    if (node.item && !node.isFolder) {
      out.push(node.item);
    }
    for (const c of node.children) {
      this.collectDescendantItems(c, out);
    }
    return out;
  }

  // ==========================================================================
  // Tree DOM Rendering & Live Updates
  // ==========================================================================
  renderTreeDom() {
    const container = document.getElementById('items-tree-container');
    if (!container) return;

    if (this.treeRoots.length === 0) {
      container.innerHTML = '<div class="mqtt-empty-tree">No items match the current filter.</div>';
      return;
    }

    container.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const root of this.treeRoots) {
      frag.appendChild(this.renderTreeNodeEl(root));
    }
    container.appendChild(frag);
  }

  renderTreeNodeEl(node) {
    const wrapper = document.createElement('div');
    wrapper.className = 'mqtt-tree-item';

    const hasChildren = node.children.length > 0;
    const isExpanded = this.expandedNodes.has(node.id);
    const isSelected = this.selectedNodeId === node.id;

    const row = document.createElement('div');
    row.className = `mqtt-tree-row${isSelected ? ' selected' : ''}`;
    row.dataset.nodeId = node.id;

    const badgeText = hasChildren
      ? String(this.countDescendants(node))
      : (node.item && node.item.updateCount > 0 ? `${node.item.updateCount}` : '');

    const statePreview = !node.isFolder && node.item
      ? formatItemState(node.item, this.itemsView.stateFormat)
      : '';

    row.innerHTML = `
      <div class="mqtt-tree-main" title="${escapeHtml(node.name)}${node.label !== node.name ? ' — ' + escapeHtml(node.label) : ''}">
        <span class="mqtt-tree-toggle${isExpanded ? ' expanded' : ''}" style="visibility: ${hasChildren ? 'visible' : 'hidden'};">▶</span>
        <span class="mqtt-tree-icon">${node.icon}</span>
        <span class="mqtt-tree-name">${escapeHtml(node.label)}</span>
      </div>
      <div style="display: flex; align-items: center; gap: 0.35rem; flex-shrink: 0;">
        ${statePreview ? `<span data-tree-state style="font-size: 0.7rem; color: var(--text-muted); max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(statePreview)}</span>` : ''}
        ${badgeText ? `<span class="mqtt-tree-count">${escapeHtml(badgeText)}</span>` : ''}
      </div>
    `;

    row.addEventListener('click', (e) => {
      const toggle = e.target.closest('.mqtt-tree-toggle');
      if (toggle && hasChildren) {
        if (isExpanded) this.expandedNodes.delete(node.id);
        else this.expandedNodes.add(node.id);
        this.renderTreeDom();
        return;
      }

      if (hasChildren && !isExpanded) {
        this.expandedNodes.add(node.id);
      }

      this.selectedNodeId = node.id;
      if (node.isFolder) {
        this.selectedFolderNode = node;
        this.selectedItemName = node.item ? node.item.name : null;
      } else {
        this.selectedFolderNode = null;
        this.selectedItemName = node.item ? node.item.name : null;
      }
      this.diffCompareIndex = -2;
      this.renderTreeDom();
      this.renderInspector();
    });

    wrapper.appendChild(row);

    if (hasChildren && isExpanded) {
      const childrenEl = document.createElement('div');
      childrenEl.className = 'mqtt-tree-children';
      for (const child of node.children) {
        childrenEl.appendChild(this.renderTreeNodeEl(child));
      }
      wrapper.appendChild(childrenEl);
    }

    return wrapper;
  }

  onItemUpdated(item) {
    // Pulse visible tree rows and refresh inline state preview + update badge
    const ids = this.itemToNodeIds.get(item.name);
    if (ids) {
      const container = document.getElementById('items-tree-container');
      const liveStateText = formatItemState(item, this.itemsView.stateFormat);
      if (container) {
        for (const id of ids) {
          const row = container.querySelector(`.mqtt-tree-row[data-node-id="${CSS.escape(id)}"]`);
          if (row) {
            row.classList.remove('pulse-update');
            void row.offsetWidth;
            row.classList.add('pulse-update');
            const stateEl = row.querySelector('[data-tree-state]');
            if (stateEl) stateEl.textContent = liveStateText;
            const badge = row.querySelector('.mqtt-tree-count');
            if (badge) badge.textContent = String(item.updateCount || 0);
          }
        }
      }
    }

    // Live-refresh inspector without clobbering user input on the Publish tab
    if (this.selectedItemName === item.name) {
      if (this.activeTab === 'command') {
        const updChip = document.getElementById('chip-item-updates');
        const timeChip = document.getElementById('chip-item-time');
        const curStateEl = document.getElementById('exp-cmd-current-state');
        if (updChip) updChip.textContent = `${item.updateCount || 0} updates`;
        if (timeChip) timeChip.textContent = item.lastUpdated ? formatTimestamp(item.lastUpdated) : 'Initial';
        if (curStateEl) curStateEl.textContent = formatItemState(item, this.itemsView.stateFormat);
      } else {
        this.renderInspector();
      }
    } else if (this.selectedFolderNode) {
      this.renderInspector();
    }
  }

  // ==========================================================================
  // Right-Pane Inspector Rendering
  // ==========================================================================
  renderInspector() {
    const titleEl = document.getElementById('items-inspector-title');
    const subtitleEl = document.getElementById('items-inspector-subtitle');
    const unselectBtn = document.getElementById('btn-items-unselect');
    const copyNameBtn = document.getElementById('btn-items-copy-name');
    const chipsEl = document.getElementById('items-inspector-chips');
    const tabsBar = document.getElementById('items-inspector-tabs-bar');
    const contentEl = document.getElementById('items-inspector-content');
    if (!contentEl) return;

    const item = this.selectedItemName ? this.store.getItem(this.selectedItemName) : null;

    // Folder selected (with no leaf item, or show folder overview if it's a virtual/group folder)
    if (this.selectedFolderNode && !this.selectedItemName) {
      if (titleEl) titleEl.textContent = this.selectedFolderNode.label;
      if (subtitleEl) subtitleEl.textContent = `${this.countDescendants(this.selectedFolderNode)} items`;
      if (unselectBtn) unselectBtn.style.display = 'inline-flex';
      if (copyNameBtn) copyNameBtn.style.display = 'none';
      if (chipsEl) chipsEl.style.display = 'none';
      if (tabsBar) tabsBar.style.display = 'none';
      this.renderFolderSummary(this.selectedFolderNode, contentEl);
      return;
    }

    if (!item) {
      if (titleEl) titleEl.textContent = 'Select an Item or Group';
      if (subtitleEl) subtitleEl.textContent = '';
      if (unselectBtn) unselectBtn.style.display = 'none';
      if (copyNameBtn) copyNameBtn.style.display = 'none';
      if (chipsEl) chipsEl.style.display = 'none';
      if (tabsBar) tabsBar.style.display = 'none';
      contentEl.innerHTML = '<div class="mqtt-empty-box">Select an item or group from the hierarchy tree on the left to inspect its live state, value diff, history, and controls.</div>';
      return;
    }

    // Selected openHAB Item (leaf or Group item)
    if (titleEl) titleEl.textContent = item.name;
    if (subtitleEl) subtitleEl.textContent = cleanItemLabel(item.label) || '';
    if (unselectBtn) unselectBtn.style.display = 'inline-flex';
    if (copyNameBtn) copyNameBtn.style.display = 'inline-flex';
    if (chipsEl) chipsEl.style.display = 'flex';
    if (tabsBar) tabsBar.style.display = 'flex';

    const typeChip = document.getElementById('chip-item-type');
    const updChip = document.getElementById('chip-item-updates');
    const timeChip = document.getElementById('chip-item-time');
    if (typeChip) typeChip.textContent = item.type || 'Item';
    if (updChip) updChip.textContent = `${item.updateCount || 0} updates`;
    if (timeChip) timeChip.textContent = item.lastUpdated ? formatTimestamp(item.lastUpdated) : 'Initial';

    this.renderInspectorBody();
  }

  renderFolderSummary(folderNode, container) {
    const members = this.collectDescendantItems(folderNode);
    if (members.length === 0) {
      container.innerHTML = '<div class="mqtt-empty-box">No items in this group.</div>';
      return;
    }

    const rows = members.map(it => {
      const formatted = formatItemState(it, this.itemsView.stateFormat);
      const deltaHtml = renderInlineDelta(it.lastDelta);
      return `
        <tr data-jump-item="${escapeHtml(it.name)}" style="cursor: pointer;">
          <td>
            <div style="font-weight: 600; color: var(--text-main);">${escapeHtml(cleanItemLabel(it.label) || it.name)}</div>
            <div style="font-size: 0.72rem; color: var(--text-dim);">${escapeHtml(it.name)}</div>
          </td>
          <td><span class="mqtt-chip">${escapeHtml(it.type)}</span></td>
          <td style="font-weight: 600;">${escapeHtml(formatted)} ${deltaHtml}</td>
          <td style="text-align: center;">${it.updateCount || 0}</td>
        </tr>
      `;
    }).join('');

    container.innerHTML = `
      <div class="mqtt-history-table-wrapper">
        <table class="mqtt-history-table">
          <thead>
            <tr>
              <th>Item</th>
              <th style="width: 140px;">Type</th>
              <th>Current State &amp; Delta</th>
              <th style="width: 80px; text-align: center;">Updates</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;

    container.querySelectorAll('tr[data-jump-item]').forEach(tr => {
      tr.addEventListener('click', () => {
        const name = tr.dataset.jumpItem;
        const ids = this.itemToNodeIds.get(name);
        if (ids && ids.size > 0) {
          this.selectedNodeId = Array.from(ids)[0];
        }
        this.selectedFolderNode = null;
        this.selectedItemName = name;
        this.renderTreeDom();
        this.renderInspector();
      });
    });
  }

  renderInspectorBody() {
    const contentEl = document.getElementById('items-inspector-content');
    const item = this.selectedItemName ? this.store.getItem(this.selectedItemName) : null;
    if (!contentEl || !item) return;

    if (this.chartInstance && this.activeTab !== 'graph') {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }

    switch (this.activeTab) {
      case 'state':
        this.renderStateTab(item, contentEl);
        break;
      case 'diff':
        this.renderDiffTab(item, contentEl);
        break;
      case 'history':
        this.renderHistoryTab(item, contentEl);
        break;
      case 'graph':
        this.renderGraphTab(item, contentEl);
        break;
      case 'json':
        this.renderJsonTab(item, contentEl);
        break;
      case 'command':
        this.renderCommandTab(item, contentEl);
        break;
      default:
        this.renderStateTab(item, contentEl);
    }
  }

  renderStateTab(item, container) {
    const formatted = formatItemState(item, 'formatted');
    const raw = String(item.state ?? 'NULL');
    const history = this.store.getItemHistory(item.name);
    const latest = history.length > 0 ? history[history.length - 1] : null;
    const deltaHtml = renderInlineDelta(latest);
    const groups = Array.isArray(item.groupNames) && item.groupNames.length > 0 ? item.groupNames.join(', ') : 'None';
    const tags = Array.isArray(item.tags) && item.tags.length > 0 ? item.tags.join(', ') : 'None';

    let quickControlsHtml = '';
    if (item.type === 'Switch') {
      quickControlsHtml = `
        <div style="display: flex; gap: 0.5rem; margin-top: 0.25rem;">
          <button type="button" class="btn-export" data-quick-cmd="ON" style="${raw === 'ON' ? 'background: var(--accent); color: var(--accent-on-solid); border-color: var(--accent-shade);' : ''}">ON</button>
          <button type="button" class="btn-export" data-quick-cmd="OFF" style="${raw === 'OFF' ? 'background: var(--accent); color: var(--accent-on-solid); border-color: var(--accent-shade);' : ''}">OFF</button>
        </div>
      `;
    } else if (item.type === 'Dimmer' || item.type === 'Rollershutter') {
      const val = Math.max(0, Math.min(100, parseInt(raw, 10) || 0));
      quickControlsHtml = `
        <div style="display: flex; align-items: center; gap: 0.75rem; margin-top: 0.25rem;">
          <input type="range" min="0" max="100" value="${val}" id="exp-quick-slider" class="range-slider" style="max-width: 280px;">
          <span id="exp-quick-slider-val" style="font-family: var(--font-mono); font-weight: 700;">${val}%</span>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="item-state-hero">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap;">
          <div>
            <div class="item-state-meta-label">Current State</div>
            <div class="item-state-hero-val">${escapeHtml(formatted)} ${deltaHtml}</div>
          </div>
          ${quickControlsHtml}
        </div>
        <div class="item-state-meta-grid">
          <div class="item-state-meta-card">
            <div class="item-state-meta-label">Raw Value</div>
            <div class="item-state-meta-val">${escapeHtml(raw)}</div>
          </div>
          <div class="item-state-meta-card">
            <div class="item-state-meta-label">Item Type</div>
            <div class="item-state-meta-val">${escapeHtml(item.type || '-')}</div>
          </div>
          <div class="item-state-meta-card">
            <div class="item-state-meta-label">Groups</div>
            <div class="item-state-meta-val">${escapeHtml(groups)}</div>
          </div>
          <div class="item-state-meta-card">
            <div class="item-state-meta-label">Semantic Tags</div>
            <div class="item-state-meta-val">${escapeHtml(tags)}</div>
          </div>
        </div>
      </div>
      <div id="exp-group-members-host" style="margin-top: 1rem;"></div>
    `;

    if (item.type === 'Group' && this.selectedFolderNode) {
      const host = container.querySelector('#exp-group-members-host');
      if (host) {
        this.renderFolderSummary(this.selectedFolderNode, host);
      }
    }

    container.querySelectorAll('[data-quick-cmd]').forEach(btn => {
      btn.addEventListener('click', () => {
        OpenHabApi.sendCommand(item.name, btn.dataset.quickCmd).catch(err => console.error(err));
      });
    });

    const slider = container.querySelector('#exp-quick-slider');
    const sliderVal = container.querySelector('#exp-quick-slider-val');
    if (slider) {
      slider.addEventListener('input', () => {
        if (sliderVal) sliderVal.textContent = `${slider.value}%`;
      });
      slider.addEventListener('change', () => {
        OpenHabApi.sendCommand(item.name, slider.value).catch(err => console.error(err));
      });
    }
  }

  renderDiffTab(item, container) {
    const history = this.store.getItemHistory(item.name);
    if (history.length < 2) {
      container.innerHTML = '<div class="mqtt-empty-box">Item has only 1 snapshot so far. Waiting for next live state update to show value diff.</div>';
      return;
    }

    const currIdx = history.length - 1;
    let prevIdx = history.length + this.diffCompareIndex;
    if (prevIdx < 0 || prevIdx >= currIdx) prevIdx = currIdx - 1;

    const optionsHtml = history.slice(0, currIdx).reverse().map((entry, revIdx) => {
      const idx = currIdx - 1 - revIdx;
      const t = new Date(entry.timestamp).toLocaleTimeString();
      const sel = idx === prevIdx ? 'selected' : '';
      return `<option value="${idx}" ${sel}>#${idx + 1} · ${t} (${escapeHtml(String(entry.state).slice(0, 32))})</option>`;
    }).join('');

    const diffHtml = renderValueDiffHtml(item, history[prevIdx], history[currIdx]);
    container.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; margin-bottom: 0.85rem; flex-wrap: wrap;">
        <div style="display: flex; align-items: center; gap: 0.5rem; font-size: 0.8rem; color: var(--text-muted);">
          <label for="exp-diff-compare-select">Compare latest against:</label>
          <select id="exp-diff-compare-select" class="custom-select" style="font-size: 0.78rem; padding: 0.25rem 0.5rem;">
            ${optionsHtml}
          </select>
        </div>
        <span class="portal-stat-badge-muted">${history.length} session snapshots</span>
      </div>
      ${diffHtml}
    `;

    const sel = container.querySelector('#exp-diff-compare-select');
    if (sel) {
      sel.addEventListener('change', (e) => {
        const chosenIdx = parseInt(e.target.value, 10);
        this.diffCompareIndex = chosenIdx - history.length;
        this.renderDiffTab(item, container);
      });
    }
  }

  renderHistoryTab(item, container) {
    const history = this.store.getItemHistory(item.name);
    if (history.length === 0) {
      container.innerHTML = '<div class="mqtt-empty-box">No session history captured yet.</div>';
      return;
    }

    const rows = history.slice().reverse().map((entry, idx) => {
      const num = history.length - idx;
      const t = new Date(entry.timestamp).toLocaleTimeString();
      const delta = entry.numericDelta ? formatSignedDelta(entry.numericDelta) : '—';
      const dt = entry.elapsedMs !== null ? formatDuration(entry.elapsedMs) : '—';
      return `
        <tr>
          <td>${num}</td>
          <td>${escapeHtml(t)}</td>
          <td style="font-weight: 600;">${escapeHtml(String(entry.state ?? ''))}</td>
          <td>${escapeHtml(delta)}</td>
          <td>${escapeHtml(dt)}</td>
          <td><span class="mqtt-chip">${escapeHtml(entry.eventType || 'Update')}</span></td>
        </tr>
      `;
    }).join('');

    container.innerHTML = `
      <div class="mqtt-history-table-wrapper">
        <table class="mqtt-history-table">
          <thead>
            <tr>
              <th style="width: 48px;">#</th>
              <th style="width: 115px;">Time</th>
              <th>State</th>
              <th style="width: 110px;">Delta</th>
              <th style="width: 85px;">Δt</th>
              <th style="width: 165px;">Event</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  async renderGraphTab(item, container) {
    const history = this.store.getItemHistory(item.name);
    const points = history
      .map(e => ({ ts: e.timestamp, parsed: parseNumericValue(e.state) }))
      .filter(p => p.parsed !== null);

    if (points.length === 0) {
      container.innerHTML = `
        <div class="mqtt-empty-box">
          No numeric values captured in this session for <code>${escapeHtml(item.name)}</code>.
          <div style="margin-top: 0.75rem;">
            <button type="button" class="btn-export" id="btn-exp-open-pers-empty">Open in Persistence Explorer ↗</button>
          </div>
        </div>
      `;
      const btn = container.querySelector('#btn-exp-open-pers-empty');
      if (btn) btn.addEventListener('click', () => window.App?.openChartForItem(item.name));
      return;
    }

    const nums = points.map(p => p.parsed.num);
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
    const unit = points[points.length - 1].parsed.unit || '';

    container.innerHTML = `
      <div class="mqtt-graph-toolbar">
        <div class="mqtt-graph-metrics">
          <span class="mqtt-chip">Min: ${min.toFixed(2)} ${escapeHtml(unit)}</span>
          <span class="mqtt-chip">Max: ${max.toFixed(2)} ${escapeHtml(unit)}</span>
          <span class="mqtt-chip">Avg: ${avg.toFixed(2)} ${escapeHtml(unit)}</span>
          <span class="mqtt-chip chip-accent">Current: ${nums[nums.length - 1]} ${escapeHtml(unit)}</span>
        </div>
        <button type="button" class="btn-export btn-xs" id="btn-exp-open-pers">Full Persistence History ↗</button>
      </div>
      <div class="mqtt-chart-container">
        <canvas id="items-explorer-chart"></canvas>
      </div>
    `;

    const btnPers = container.querySelector('#btn-exp-open-pers');
    if (btnPers) btnPers.addEventListener('click', () => window.App?.openChartForItem(item.name));

    await OpenHabApi.loadChartJs();
    if (typeof window.Chart === 'undefined') return;
    const canvas = container.querySelector('#items-explorer-chart');
    if (!canvas) return;

    if (this.chartInstance) {
      this.chartInstance.destroy();
    }

    const styles = getComputedStyle(document.documentElement);
    const accent = styles.getPropertyValue('--accent').trim() || '#e64a19';
    const textMuted = styles.getPropertyValue('--text-muted').trim() || '#71717a';
    const gridColor = styles.getPropertyValue('--border-color').trim() || 'rgba(0,0,0,0.1)';

    this.chartInstance = new window.Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: points.map(p => new Date(p.ts).toLocaleTimeString()),
        datasets: [{
          label: `${item.name}${unit ? ' (' + unit + ')' : ''}`,
          data: nums,
          borderColor: accent,
          backgroundColor: 'transparent',
          tension: 0.2,
          pointRadius: points.length > 40 ? 1 : 3
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: textMuted, maxTicksLimit: 8 }, grid: { color: gridColor } },
          y: { ticks: { color: textMuted }, grid: { color: gridColor } }
        }
      }
    });
  }

  renderJsonTab(item, container) {
    container.innerHTML = `<div class="mqtt-json-box"><pre style="margin: 0;">${highlightJson(item)}</pre></div>`;
  }

  renderCommandTab(item, container) {
    const isCommand = this.commandMode === 'command';
    const rawState = item.state !== undefined && item.state !== null ? String(item.state) : 'NULL';
    const formattedState = formatItemState(item, this.itemsView.stateFormat);
    const unit = getItemUnit(item);
    const options = isCommand ? getItemCommandOptions(item) : getItemStateOptions(item);

    // Specialized visual controls (Color / Dimmer / Rollershutter / DateTime)
    let specializedHtml = '';
    if (isItemColor(item)) {
      const hex = hsbToRgbHex(rawState) || '#ffffff';
      const swatches = COLOR_PRESETS.map(p =>
        `<button type="button" class="cmd-color-swatch" style="background: ${p.hex};" data-exp-swatch="${p.hex}" title="${escapeHtml(p.name)}"></button>`
      ).join('');
      specializedHtml = `
        <div class="cmd-specialized-box" style="margin-bottom: 1rem;">
          <div class="cmd-spec-label"><span>Color Picker (HSB)</span></div>
          <div class="cmd-color-layout">
            <div class="cmd-color-main-row">
              <div class="cmd-color-picker-wrapper">
                <input type="color" id="exp-color-picker" class="cmd-color-picker" value="${hex}">
                <div class="cmd-color-info">
                  <span style="color: var(--text-dim);">HSB Value</span>
                  <span class="cmd-color-hsb-val" id="exp-color-hsb">${escapeHtml(rawState)}</span>
                </div>
              </div>
              <div class="cmd-color-swatches-grid">${swatches}</div>
            </div>
          </div>
        </div>
      `;
    } else if (isItemDimmer(item) || isItemRollershutter(item)) {
      const val = Math.max(0, Math.min(100, parseInt(rawState, 10) || 0));
      specializedHtml = `
        <div class="cmd-specialized-box" style="margin-bottom: 1rem;">
          <div class="cmd-spec-label"><span>${isItemRollershutter(item) ? 'Position' : 'Level'} (0–100%)</span></div>
          <div class="cmd-spec-slider-row">
            <input type="range" id="exp-cmd-slider" class="range-slider" min="0" max="100" value="${val}">
            <span class="cmd-spec-slider-badge" id="exp-cmd-slider-val">${val}%</span>
          </div>
        </div>
      `;
    } else if (item.type === 'DateTime') {
      const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      specializedHtml = `
        <div class="cmd-specialized-box" style="margin-bottom: 1rem;">
          <div class="cmd-spec-label"><span>Date &amp; Time Picker</span></div>
          <div class="cmd-spec-datetime-row">
            <input type="datetime-local" id="exp-cmd-datetime" class="cmd-spec-datetime-input" value="${nowLocal}">
            <button type="button" class="btn-export btn-xs" id="exp-cmd-datetime-now">Now</button>
          </div>
        </div>
      `;
    }

    const chipsHtml = options.map(opt => {
      const val = typeof opt === 'string' ? opt : (opt.command ?? opt.value ?? '');
      const lbl = typeof opt === 'string' ? opt : (opt.label && opt.label !== val ? `${val} (${opt.label})` : val);
      return `<button type="button" class="cmd-chip" data-exp-chip="${escapeHtml(String(val))}">${escapeHtml(String(lbl))}</button>`;
    }).join('');

    const defaultPayload = (rawState === 'NULL' || rawState === 'UNDEF') ? '' : rawState;

    container.innerHTML = `
      <div class="mqtt-publisher-panel-card" style="padding: 0; max-width: 620px;">
        <!-- Item Overview Bar -->
        <div class="modal-cmd-meta-box">
          <div class="modal-cmd-meta-row">
            <span class="modal-cmd-meta-label">Label:</span>
            <span class="modal-cmd-meta-val">${escapeHtml(cleanItemLabel(item.label) || item.name)}</span>
          </div>
          <div class="modal-cmd-meta-row">
            <span class="modal-cmd-meta-label">Type:</span>
            <span class="modal-cmd-meta-val">${escapeHtml(item.type || '-')}</span>
          </div>
          <div class="modal-cmd-meta-row">
            <span class="modal-cmd-meta-label">Current State:</span>
            <span class="modal-cmd-meta-val" id="exp-cmd-current-state" style="font-weight: 600; color: var(--accent-cyan);">${escapeHtml(formattedState)}</span>
          </div>
        </div>

        <!-- Segmented Mode Switcher -->
        <div class="modal-cmd-mode-selector" role="tablist" aria-label="Action Mode">
          <button type="button" class="modal-cmd-mode-btn${isCommand ? ' active' : ''}" data-mode="command" role="tab" aria-selected="${isCommand ? 'true' : 'false'}">⚡ Send Command</button>
          <button type="button" class="modal-cmd-mode-btn${!isCommand ? ' active' : ''}" data-mode="update" role="tab" aria-selected="${!isCommand ? 'true' : 'false'}">📝 Post State Update</button>
        </div>

        ${specializedHtml}

        ${chipsHtml ? `
          <div style="margin-bottom: 1rem;">
            <label class="modal-cmd-input-label">${isCommand ? 'Supported Commands:' : 'Common States:'}</label>
            <div class="modal-cmd-chips-container">${chipsHtml}</div>
          </div>
        ` : ''}

        <!-- Payload Input + Unit Badge -->
        <form id="exp-cmd-form">
          <div style="margin-bottom: 1rem;">
            <label for="exp-cmd-input" class="modal-cmd-input-label">${isCommand ? 'Command Payload:' : 'State Payload:'}</label>
            <div class="cmd-payload-input-wrap">
              <input type="text" id="exp-cmd-input" class="form-input" value="${escapeHtml(defaultPayload)}"
                placeholder="Enter payload value"
                style="width: 100%; padding: 0.6rem 0.85rem; font-size: 0.92rem; font-family: var(--font-mono);" autocomplete="off">
              ${unit ? `<button type="button" id="exp-cmd-unit-badge" class="cmd-unit-badge" title="Click to toggle unit (${escapeHtml(unit)}) in payload">${escapeHtml(unit)}</button>` : ''}
            </div>
          </div>

          <div id="exp-cmd-status" class="modal-cmd-status" style="display: none;"></div>

          <div style="display: flex; align-items: center; gap: 0.6rem;">
            <button type="submit" class="btn-chart-link" style="padding: 0.45rem 0.95rem; font-size: 0.82rem;">
              ${isCommand ? '⚡ Send Command' : '📝 Post Update'}
            </button>
          </div>
        </form>
      </div>
    `;

    const input = container.querySelector('#exp-cmd-input');

    container.querySelectorAll('.modal-cmd-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.commandMode = btn.dataset.mode;
        this.renderCommandTab(item, container);
      });
    });

    container.querySelectorAll('[data-exp-chip]').forEach(chip => {
      chip.addEventListener('click', () => {
        if (input) input.value = chip.dataset.expChip;
        container.querySelectorAll('[data-exp-chip]').forEach(c => c.classList.toggle('active', c === chip));
      });
    });

    // Color picker & swatches
    const colorPicker = container.querySelector('#exp-color-picker');
    const colorHsbEl = container.querySelector('#exp-color-hsb');
    const applyHexColor = (hexVal) => {
      const hsb = rgbHexToHsb(hexVal);
      if (input) input.value = hsb;
      if (colorHsbEl) colorHsbEl.textContent = hsb;
      if (colorPicker) colorPicker.value = hexVal;
    };
    if (colorPicker) {
      colorPicker.addEventListener('input', (e) => applyHexColor(e.target.value));
    }
    container.querySelectorAll('[data-exp-swatch]').forEach(sw => {
      sw.addEventListener('click', () => applyHexColor(sw.dataset.expSwatch));
    });

    // Dimmer / Rollershutter slider
    const slider = container.querySelector('#exp-cmd-slider');
    const sliderVal = container.querySelector('#exp-cmd-slider-val');
    if (slider) {
      slider.addEventListener('input', () => {
        if (sliderVal) sliderVal.textContent = `${slider.value}%`;
        if (input) input.value = slider.value;
      });
    }

    // DateTime picker
    const dtInput = container.querySelector('#exp-cmd-datetime');
    const dtNowBtn = container.querySelector('#exp-cmd-datetime-now');
    if (dtInput) {
      dtInput.addEventListener('change', () => {
        if (dtInput.value && input) {
          input.value = new Date(dtInput.value).toISOString();
        }
      });
    }
    if (dtNowBtn) {
      dtNowBtn.addEventListener('click', () => {
        const now = new Date();
        if (input) input.value = now.toISOString();
        if (dtInput) {
          dtInput.value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        }
      });
    }

    // Unit toggle badge
    const unitBadge = container.querySelector('#exp-cmd-unit-badge');
    if (unitBadge && input && unit) {
      unitBadge.addEventListener('click', () => {
        const cur = input.value.trim();
        if (cur.endsWith(` ${unit}`)) {
          input.value = cur.slice(0, -(unit.length + 1)).trim();
        } else if (cur) {
          input.value = `${cur} ${unit}`;
        }
      });
    }

    // Submit form
    const form = container.querySelector('#exp-cmd-form');
    const statusEl = container.querySelector('#exp-cmd-status');
    if (form && input) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const val = input.value;
        if (statusEl) {
          statusEl.style.display = 'block';
          statusEl.className = 'modal-cmd-status status-loading';
          statusEl.textContent = isCommand ? 'Sending command...' : 'Posting state update...';
        }
        try {
          if (isCommand) {
            await OpenHabApi.sendCommand(item.name, val);
          } else {
            await OpenHabApi.postUpdate(item.name, val);
          }
          if (statusEl) {
            statusEl.className = 'modal-cmd-status status-success';
            statusEl.textContent = isCommand
              ? `✓ Command "${val}" sent to ${item.name}`
              : `✓ State "${val}" posted to ${item.name}`;
          }
        } catch (err) {
          if (statusEl) {
            statusEl.className = 'modal-cmd-status status-error';
            statusEl.textContent = `✕ ${err.message || 'Operation failed'}`;
          }
        }
      });
    }
  }
}

export default ItemsExplorer;
