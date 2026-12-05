import type {
  DockDropZone,
  DockNode,
  FloatingPanelState,
  MinimizedWidgetState,
  SplitNode,
  TabGroupNode,
  WidgetComplexity,
  WidgetLeafNode,
  WidgetTypeId,
  WorkspaceLayoutState
} from '../../shared/workspaceTypes';

let idCounter = 1;
export function nextLayoutId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter}`;
}

export function createWidgetLeaf(
  widgetType: WidgetTypeId,
  overrides: Partial<WidgetLeafNode> = {}
): WidgetLeafNode {
  return {
    kind: 'widget',
    id: overrides.id ?? nextLayoutId(widgetType),
    widgetType,
    complexity: overrides.complexity ?? 'standard',
    pinned: overrides.pinned ?? false,
    locked: overrides.locked ?? false,
    linkedTrackId: overrides.linkedTrackId ?? null,
    title: overrides.title,
    styleOverride: overrides.styleOverride
  };
}

export function normalizeSizes(sizes: number[]): number[] {
  if (sizes.length === 0) return [];
  const safe = sizes.map((s) => (Number.isFinite(s) && s > 0.05 ? s : 0.05));
  const sum = safe.reduce((acc, s) => acc + s, 0);
  if (sum <= 0 || !Number.isFinite(sum)) return safe.map(() => 1 / safe.length);
  return safe.map((s) => s / sum);
}

export function collectWidgets(node: DockNode | null): WidgetLeafNode[] {
  if (!node) return [];
  if (node.kind === 'widget') return [node];
  if (node.kind === 'tabs') return [...node.tabs];
  return node.children.flatMap(collectWidgets);
}

export function findWidgetInNode(node: DockNode | null, widgetId: string): WidgetLeafNode | null {
  if (!node) return null;
  if (node.kind === 'widget') return node.id === widgetId ? node : null;
  if (node.kind === 'tabs') return node.tabs.find((t) => t.id === widgetId) ?? null;
  for (const child of node.children) {
    const found = findWidgetInNode(child, widgetId);
    if (found) return found;
  }
  return null;
}

function findNodeById(node: DockNode | null, id: string): DockNode | null {
  if (!node) return null;
  if (node.id === id) return node;
  if (node.kind === 'split') {
    for (const c of node.children) {
      const hit = findNodeById(c, id);
      if (hit) return hit;
    }
  }
  return null;
}

export function updateWidgetInNode(
  node: DockNode | null,
  widgetId: string,
  updater: (w: WidgetLeafNode) => WidgetLeafNode
): DockNode | null {
  if (!node) return null;
  if (node.kind === 'widget') {
    return node.id === widgetId ? updater(node) : node;
  }
  if (node.kind === 'tabs') {
    const idx = node.tabs.findIndex((t) => t.id === widgetId);
    if (idx < 0) return node;
    const nextTabs = node.tabs.map((t) => (t.id === widgetId ? updater(t) : t));
    return { ...node, tabs: nextTabs };
  }
  return {
    ...node,
    children: node.children.map((c) => updateWidgetInNode(c, widgetId, updater)!).filter(Boolean)
  };
}

/**
 * Removes a widget from a DockNode tree and performs intelligent automatic reflow:
 * - Collapses single-tab TabGroups back to WidgetLeafNode
 * - Redistributes freed split space proportionally among remaining siblings
 * - Collapses single-child SplitNodes cleanly so zero dead gaps remain
 */
export function removeWidgetFromNode(
  node: DockNode | null,
  widgetId: string
): { root: DockNode | null; removed: WidgetLeafNode | null } {
  if (!node) return { root: null, removed: null };

  if (node.kind === 'widget') {
    if (node.id === widgetId) return { root: null, removed: node };
    return { root: node, removed: null };
  }

  if (node.kind === 'tabs') {
    const idx = node.tabs.findIndex((t) => t.id === widgetId);
    if (idx < 0) return { root: node, removed: null };
    const removed = node.tabs[idx];
    const nextTabs = node.tabs.filter((t) => t.id !== widgetId);
    if (nextTabs.length === 0) return { root: null, removed };
    if (nextTabs.length === 1) return { root: nextTabs[0], removed };
    const nextActive =
      node.activeWidgetId === widgetId ? nextTabs[Math.max(0, idx - 1)].id : node.activeWidgetId;
    return {
      root: { ...node, tabs: nextTabs, activeWidgetId: nextActive },
      removed
    };
  }

  let removed: WidgetLeafNode | null = null;
  const nextChildren: DockNode[] = [];
  const nextSizes: number[] = [];

  for (let i = 0; i < node.children.length; i++) {
    const res = removeWidgetFromNode(node.children[i], widgetId);
    if (res.removed) removed = res.removed;
    if (res.root) {
      nextChildren.push(res.root);
      nextSizes.push(node.sizes[i] ?? 1 / node.children.length);
    }
  }

  if (!removed) return { root: node, removed: null };
  if (nextChildren.length === 0) return { root: null, removed };
  if (nextChildren.length === 1) return { root: nextChildren[0], removed };

  return {
    root: {
      ...node,
      children: nextChildren,
      sizes: normalizeSizes(nextSizes)
    },
    removed
  };
}

function insertRelativeToNode(
  node: DockNode,
  targetId: string,
  incoming: WidgetLeafNode,
  zone: Exclude<DockDropZone, 'edge-left' | 'edge-right' | 'edge-top' | 'edge-bottom'>
): { node: DockNode; inserted: boolean } {
  if (node.id === targetId || (node.kind === 'tabs' && node.tabs.some((t) => t.id === targetId))) {
    if (zone === 'center') {
      if (node.kind === 'tabs') {
        return {
          inserted: true,
          node: {
            ...node,
            tabs: [...node.tabs, incoming],
            activeWidgetId: incoming.id
          }
        };
      }
      if (node.kind === 'widget') {
        const tabNode: TabGroupNode = {
          kind: 'tabs',
          id: nextLayoutId('tabs'),
          activeWidgetId: incoming.id,
          tabs: [node, incoming]
        };
        return { inserted: true, node: tabNode };
      }
      // SplitNode dropped on 'center': attach to its first child as a tab if possible
      if (node.kind === 'split' && node.children.length > 0) {
        const firstRes = insertRelativeToNode(node.children[0], node.children[0].id, incoming, 'center');
        if (firstRes.inserted) {
          const nextChildren = [...node.children];
          nextChildren[0] = firstRes.node;
          return { inserted: true, node: { ...node, children: nextChildren } };
        }
      }
    }

    const orientation: 'horizontal' | 'vertical' =
      zone === 'left' || zone === 'right' ? 'horizontal' : 'vertical';
    const first = zone === 'left' || zone === 'top' ? incoming : node;
    const second = zone === 'left' || zone === 'top' ? node : incoming;
    const split: SplitNode = {
      kind: 'split',
      id: nextLayoutId('split'),
      orientation,
      sizes: [0.5, 0.5],
      children: [first, second]
    };
    return { inserted: true, node: split };
  }

  if (node.kind === 'split') {
    let inserted = false;
    const nextChildren = node.children.map((c) => {
      if (inserted) return c;
      const res = insertRelativeToNode(c, targetId, incoming, zone);
      if (res.inserted) inserted = true;
      return res.node;
    });
    return {
      inserted,
      node: inserted ? { ...node, children: nextChildren } : node
    };
  }

  return { node, inserted: false };
}

/**
 * Docks a widget into a target node or workspace edge.
 * If the widget already exists in the tree, it is removed & reflowed first
 * (remapping targetId if removing it collapsed a 2-tab TabGroup).
 */
export function dockWidgetInTree(
  root: DockNode | null,
  widget: WidgetLeafNode,
  targetId: string | null,
  zone: DockDropZone
): DockNode {
  let effectiveTargetId = targetId;
  if (root && targetId) {
    const targetNode = findNodeById(root, targetId);
    if (
      targetNode &&
      targetNode.kind === 'tabs' &&
      targetNode.tabs.length === 2 &&
      targetNode.tabs.some((t) => t.id === widget.id)
    ) {
      const sibling = targetNode.tabs.find((t) => t.id !== widget.id);
      if (sibling) effectiveTargetId = sibling.id;
    }
  }

  const cleaned = root ? removeWidgetFromNode(root, widget.id).root : null;
  if (!cleaned) return widget;

  if (
    zone === 'edge-left' ||
    zone === 'edge-right' ||
    zone === 'edge-top' ||
    zone === 'edge-bottom' ||
    !effectiveTargetId
  ) {
    const isHoriz =
      zone === 'edge-left' ||
      zone === 'edge-right' ||
      zone === 'left' ||
      zone === 'right' ||
      zone === 'center';
    const orientation: 'horizontal' | 'vertical' = isHoriz ? 'horizontal' : 'vertical';
    const incomingFirst =
      zone === 'edge-left' || zone === 'edge-top' || zone === 'left' || zone === 'top';
    const children = incomingFirst ? [widget, cleaned] : [cleaned, widget];
    const sizes = incomingFirst ? [0.28, 0.72] : [0.72, 0.28];
    return {
      kind: 'split',
      id: nextLayoutId('split'),
      orientation,
      sizes,
      children
    };
  }

  const res = insertRelativeToNode(cleaned, effectiveTargetId, widget, zone);
  if (res.inserted) return res.node;

  return {
    kind: 'split',
    id: nextLayoutId('split'),
    orientation: 'horizontal',
    sizes: [0.7, 0.3],
    children: [cleaned, widget]
  };
}

export function resizeSplitInNode(
  node: DockNode | null,
  splitId: string,
  dividerIndex: number,
  deltaFraction: number,
  minFraction = 0.12
): DockNode | null {
  if (!node || !Number.isFinite(deltaFraction) || deltaFraction === 0) return node;
  if (node.kind === 'split' && node.id === splitId) {
    if (dividerIndex < 0 || dividerIndex >= node.sizes.length - 1) return node;
    const nextSizes = normalizeSizes(node.sizes);
    const combined = nextSizes[dividerIndex] + nextSizes[dividerIndex + 1];
    const effectiveMin = Math.min(minFraction, combined * 0.45);
    let left = nextSizes[dividerIndex] + deltaFraction;
    left = Math.max(effectiveMin, Math.min(combined - effectiveMin, left));
    const right = combined - left;
    if (Math.abs(left - nextSizes[dividerIndex]) < 1e-6) return node;
    nextSizes[dividerIndex] = left;
    nextSizes[dividerIndex + 1] = right;
    return { ...node, sizes: normalizeSizes(nextSizes) };
  }
  if (node.kind === 'split') {
    let changed = false;
    const nextChildren = node.children.map((c) => {
      const updated = resizeSplitInNode(c, splitId, dividerIndex, deltaFraction, minFraction)!;
      if (updated !== c) changed = true;
      return updated;
    });
    return changed ? { ...node, children: nextChildren } : node;
  }
  return node;
}

export function setActiveTabInNode(node: DockNode | null, tabGroupId: string, widgetId: string): DockNode | null {
  if (!node) return null;
  if (node.kind === 'tabs' && node.id === tabGroupId) {
    if (node.activeWidgetId === widgetId) return node;
    if (node.tabs.some((t) => t.id === widgetId)) {
      return { ...node, activeWidgetId: widgetId };
    }
    return node;
  }
  if (node.kind === 'split') {
    let changed = false;
    const nextChildren = node.children.map((c) => {
      const updated = setActiveTabInNode(c, tabGroupId, widgetId)!;
      if (updated !== c) changed = true;
      return updated;
    });
    return changed ? { ...node, children: nextChildren } : node;
  }
  return node;
}

export function locateWidgetInWorkspace(
  state: WorkspaceLayoutState,
  widgetId: string
): {
  widget: WidgetLeafNode;
  location: 'docked' | 'floating' | 'minimized' | 'detached';
} | null {
  const docked = findWidgetInNode(state.mainRoot, widgetId);
  if (docked) return { widget: docked, location: 'docked' };

  if (state.maximized) {
    const snapHit = findWidgetInNode(state.maximized.snapshotMainRoot, widgetId);
    if (snapHit) return { widget: snapHit, location: 'docked' };
  }

  const fl = state.floating.find((f) => f.widget.id === widgetId);
  if (fl) return { widget: fl.widget, location: 'floating' };

  const min = state.minimized.find((m) => m.widget.id === widgetId);
  if (min) return { widget: min.widget, location: 'minimized' };

  for (const w of state.detachedWindows) {
    const det = findWidgetInNode(w.root, widgetId);
    if (det) return { widget: det, location: 'detached' };
  }
  return null;
}

export function updateWidgetAnywhere(
  state: WorkspaceLayoutState,
  widgetId: string,
  updater: (w: WidgetLeafNode) => WidgetLeafNode
): WorkspaceLayoutState {
  return {
    ...state,
    mainRoot: updateWidgetInNode(state.mainRoot, widgetId, updater),
    maximized: state.maximized
      ? {
          ...state.maximized,
          snapshotMainRoot: updateWidgetInNode(state.maximized.snapshotMainRoot, widgetId, updater)
        }
      : null,
    floating: state.floating.map((f) => (f.widget.id === widgetId ? { ...f, widget: updater(f.widget) } : f)),
    minimized: state.minimized.map((m) => (m.widget.id === widgetId ? { ...m, widget: updater(m.widget) } : m)),
    detachedWindows: state.detachedWindows.map((d) => ({
      ...d,
      root: updateWidgetInNode(d.root, widgetId, updater) ?? d.root
    }))
  };
}

export function removeWidgetAnywhere(
  state: WorkspaceLayoutState,
  widgetId: string
): { state: WorkspaceLayoutState; removed: WidgetLeafNode | null } {
  let removed: WidgetLeafNode | null = null;
  let nextMain = state.mainRoot;
  let nextMaximized = state.maximized;

  if (state.maximized?.widgetId === widgetId) {
    const restored = toggleInternalMaximize(state, widgetId);
    nextMain = restored.mainRoot;
    nextMaximized = null;
  } else if (state.maximized) {
    const snapRes = removeWidgetFromNode(state.maximized.snapshotMainRoot, widgetId);
    if (snapRes.removed) {
      removed = snapRes.removed;
      nextMaximized = { ...state.maximized, snapshotMainRoot: snapRes.root };
    }
  }

  const mainRes = removeWidgetFromNode(nextMain, widgetId);
  if (mainRes.removed) removed = mainRes.removed;

  const fl = state.floating.find((f) => f.widget.id === widgetId);
  if (fl) removed = fl.widget;
  const nextFloating: FloatingPanelState[] = state.floating.filter((f) => f.widget.id !== widgetId);

  const min = state.minimized.find((m) => m.widget.id === widgetId);
  if (min) removed = min.widget;
  const nextMinimized: MinimizedWidgetState[] = state.minimized.filter((m) => m.widget.id !== widgetId);

  const nextDetached = state.detachedWindows
    .map((d) => {
      const r = removeWidgetFromNode(d.root, widgetId);
      if (r.removed) removed = r.removed;
      return r.root ? { ...d, root: r.root } : null;
    })
    .filter((d): d is NonNullable<typeof d> => d !== null);

  return {
    removed,
    state: {
      ...state,
      mainRoot: mainRes.root,
      floating: nextFloating,
      minimized: nextMinimized,
      detachedWindows: nextDetached,
      maximized: nextMaximized
    }
  };
}

export function toggleInternalMaximize(state: WorkspaceLayoutState, widgetId: string): WorkspaceLayoutState {
  if (state.maximized?.widgetId === widgetId) {
    // Preserve any property edits to the maximized widget AND any newly docked widgets added while maximized
    let restored = state.maximized.snapshotMainRoot;
    const currentWidgets = collectWidgets(state.mainRoot);
    const snapshotIds = new Set(collectWidgets(restored).map((w) => w.id));
    for (const cw of currentWidgets) {
      if (snapshotIds.has(cw.id)) {
        restored = updateWidgetInNode(restored, cw.id, () => cw);
      } else {
        restored = dockWidgetInTree(restored, cw, null, 'edge-right');
      }
    }
    return {
      ...state,
      mainRoot: restored,
      maximized: null
    };
  }
  const found = findWidgetInNode(state.mainRoot, widgetId);
  if (!found) return state;

  const snapshot = state.maximized ? state.maximized.snapshotMainRoot : state.mainRoot;
  return {
    ...state,
    maximized: {
      widgetId,
      snapshotMainRoot: snapshot
    },
    mainRoot: found
  };
}

export function minimizeWidgetInWorkspace(state: WorkspaceLayoutState, widgetId: string): WorkspaceLayoutState {
  const { state: cleaned, removed } = removeWidgetAnywhere(state, widgetId);
  if (!removed) return state;
  return {
    ...cleaned,
    minimized: [...cleaned.minimized, { widget: removed }]
  };
}

export function restoreMinimizedWidget(state: WorkspaceLayoutState, widgetId: string): WorkspaceLayoutState {
  const entry = state.minimized.find((m) => m.widget.id === widgetId);
  if (!entry) return state;
  const nextMinimized = state.minimized.filter((m) => m.widget.id !== widgetId);
  const nextMain = dockWidgetInTree(state.mainRoot, entry.widget, null, 'edge-right');
  return {
    ...state,
    minimized: nextMinimized,
    mainRoot: nextMain
  };
}

export function floatWidgetInWorkspace(state: WorkspaceLayoutState, widgetId: string): WorkspaceLayoutState {
  const { state: cleaned, removed } = removeWidgetAnywhere(state, widgetId);
  if (!removed) return state;
  const maxZ = cleaned.floating.reduce((m, f) => Math.max(m, f.zIndex), 10);
  return {
    ...cleaned,
    floating: [
      ...cleaned.floating,
      {
        widget: removed,
        x: 120 + (cleaned.floating.length % 5) * 28,
        y: 90 + (cleaned.floating.length % 5) * 24,
        width: 520,
        height: 360,
        zIndex: maxZ + 1
      }
    ]
  };
}

export function setWidgetComplexity(
  state: WorkspaceLayoutState,
  widgetId: string,
  complexity: WidgetComplexity
): WorkspaceLayoutState {
  return updateWidgetAnywhere(state, widgetId, (w) => ({ ...w, complexity }));
}

export function mergeMissingWidgetsFromRoot(
  currentRoot: DockNode | null,
  templateRoot: DockNode | null
): DockNode | null {
  if (!templateRoot) return currentRoot;
  const existingTypes = new Set(collectWidgets(currentRoot).map((w) => w.widgetType));
  const incoming = collectWidgets(templateRoot).filter((w) => !existingTypes.has(w.widgetType));
  let next = currentRoot;
  for (const w of incoming) {
    next = dockWidgetInTree(next, { ...w, id: nextLayoutId(w.widgetType) }, null, 'edge-right');
  }
  return next;
}
