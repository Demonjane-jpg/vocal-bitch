import type {
  BackgroundCustomization,
  DetachedWindowState,
  DockDropZone,
  DockNode,
  GraphicsPerfProfile,
  PartialRestoreMode,
  ShortcutBinding,
  WidgetComplexity,
  WidgetTypeId,
  WorkspaceLayoutState,
  WorkspacePresetFile
} from '../../shared/workspaceTypes';
import type { ThemeTokens } from '../../shared/themeTypes';
import type { UserSettingsData } from '../../shared/ipcTypes';
import {
  BUILTIN_WORKSPACE_PRESETS,
  buildAllInOneLayout
} from '../workspace/defaultPresets';
import {
  collectWidgets,
  createWidgetLeaf,
  dockWidgetInTree,
  floatWidgetInWorkspace,
  locateWidgetInWorkspace,
  mergeMissingWidgetsFromRoot,
  minimizeWidgetInWorkspace,
  nextLayoutId,
  removeWidgetAnywhere,
  resizeSplitInNode,
  restoreMinimizedWidget,
  setActiveTabInNode,
  setWidgetComplexity,
  toggleInternalMaximize,
  updateWidgetAnywhere
} from '../workspace/layoutModel';
import { applyThemeToDocument, BUILTIN_THEMES, getThemeById } from '../theme/themes';

const MAX_LAYOUT_UNDO = 60;
const MAX_FLOATING_Z = 900; // Always keep CommandPalette (zIndex 1000) above all floating panels

export const DEFAULT_SHORTCUTS: ShortcutBinding[] = [
  { id: 'play_pause', label: 'Play / Pause', keys: 'Space' },
  { id: 'save_project', label: 'Save Project', keys: 'Ctrl+S' },
  { id: 'save_project_as', label: 'Save Project As', keys: 'Ctrl+Shift+S' },
  { id: 'open_project', label: 'Open Project', keys: 'Ctrl+O' },
  { id: 'command_palette', label: 'Command Palette', keys: 'Ctrl+K' },
  { id: 'project_undo', label: 'Undo Project Edit', keys: 'Ctrl+Z' },
  { id: 'project_redo', label: 'Redo Project Edit', keys: 'Ctrl+Y' },
  { id: 'layout_undo', label: 'Undo Layout Change', keys: 'Ctrl+Alt+Z' },
  { id: 'layout_redo', label: 'Redo Layout Change', keys: 'Ctrl+Alt+Y' },
  { id: 'exit_maximize', label: 'Restore Maximized Widget', keys: 'Escape' }
];

export function normalizeShortcutString(raw: string): string {
  const parts = raw
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  let hasCtrl = false;
  let hasAlt = false;
  let hasShift = false;
  let key = '';
  for (const p of parts) {
    const lo = p.toLowerCase();
    if (lo === 'ctrl' || lo === 'control' || lo === 'cmd' || lo === 'meta' || lo === 'cmdorctrl') {
      hasCtrl = true;
    } else if (lo === 'alt' || lo === 'option') {
      hasAlt = true;
    } else if (lo === 'shift') {
      hasShift = true;
    } else if (lo === 'space' || lo === 'spacebar' || p === ' ') {
      key = 'Space';
    } else if (lo === 'esc' || lo === 'escape') {
      key = 'Escape';
    } else if (p.length === 1) {
      key = p.toUpperCase();
    } else {
      key = p[0].toUpperCase() + p.slice(1);
    }
  }
  const out: string[] = [];
  if (hasCtrl) out.push('Ctrl');
  if (hasAlt) out.push('Alt');
  if (hasShift) out.push('Shift');
  if (key) out.push(key);
  return out.join('+');
}

export function eventToShortcutString(e: KeyboardEvent): string {
  const k = e.key;
  if (k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta') return '';
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (k === ' ' || e.code === 'Space') parts.push('Space');
  else if (k === 'Escape') parts.push('Escape');
  else if (k.length === 1) parts.push(k.toUpperCase());
  else parts.push(k);
  return normalizeShortcutString(parts.join('+'));
}

export function findShortcutConflicts(bindings: ShortcutBinding[]): string[] {
  const seen = new Map<string, string[]>();
  for (const b of bindings) {
    const norm = normalizeShortcutString(b.keys).toLowerCase();
    if (!norm) continue;
    const arr = seen.get(norm) ?? [];
    arr.push(b.label);
    seen.set(norm, arr);
  }
  const conflicts: string[] = [];
  for (const [k, labels] of seen.entries()) {
    if (labels.length > 1) {
      conflicts.push(`${k}: ${labels.join(' & ')}`);
    }
  }
  return conflicts;
}

function findTabGroupContaining(
  node: DockNode | null,
  widgetId: string
): { groupId: string; isActive: boolean } | null {
  if (!node) return null;
  if (node.kind === 'tabs') {
    if (node.tabs.some((t) => t.id === widgetId)) {
      return { groupId: node.id, isActive: node.activeWidgetId === widgetId };
    }
    return null;
  }
  if (node.kind === 'split') {
    for (const c of node.children) {
      const hit = findTabGroupContaining(c, widgetId);
      if (hit) return hit;
    }
  }
  return null;
}

function findLargestTabGroupId(node: DockNode | null): { id: string; count: number } | null {
  if (!node) return null;
  if (node.kind === 'tabs') return { id: node.id, count: node.tabs.length };
  if (node.kind === 'split') {
    let best: { id: string; count: number } | null = null;
    for (const c of node.children) {
      const hit = findLargestTabGroupId(c);
      if (hit && (!best || hit.count > best.count)) best = hit;
    }
    return best;
  }
  return null;
}

function findFirstByType(node: DockNode | null, widgetType: WidgetTypeId): string | null {
  if (!node) return null;
  if (node.kind === 'widget') return node.widgetType === widgetType ? node.id : null;
  if (node.kind === 'tabs') return node.tabs.find((t) => t.widgetType === widgetType)?.id ?? null;
  for (const c of node.children) {
    const hit = findFirstByType(c, widgetType);
    if (hit) return hit;
  }
  return null;
}

function normalizeFloatingZ(floating: WorkspaceLayoutState['floating']): WorkspaceLayoutState['floating'] {
  const maxZ = floating.reduce((m, f) => Math.max(m, f.zIndex), 10);
  if (maxZ < MAX_FLOATING_Z) return floating;
  const sorted = [...floating].sort((a, b) => a.zIndex - b.zIndex);
  const zMap = new Map<string, number>();
  sorted.forEach((f, idx) => zMap.set(f.widget.id, 20 + idx));
  return floating.map((f) => ({ ...f, zIndex: zMap.get(f.widget.id) ?? 20 }));
}

export interface WorkspaceSnapshot {
  layout: WorkspaceLayoutState;
  themeId: string;
  customThemes: ThemeTokens[];
  shortcuts: ShortcutBinding[];
  graphicsProfile: GraphicsPerfProfile;
  background: BackgroundCustomization;
  isRecordingActive: boolean;
  isArrangementLocked: boolean;
  canUndoLayout: boolean;
  canRedoLayout: boolean;
}

type WorkspaceListener = (snap: WorkspaceSnapshot) => void;

export type WorkspaceBroadcastFn = (
  layout: WorkspaceLayoutState,
  themeId: string,
  gp: GraphicsPerfProfile,
  customThemes: ThemeTokens[],
  background: BackgroundCustomization,
  shortcuts: ShortcutBinding[]
) => void;

export class WorkspaceStore {
  private layout: WorkspaceLayoutState;
  private themeId = 'iridescent_glass';
  private customThemes: ThemeTokens[] = [];
  private shortcuts: ShortcutBinding[] = DEFAULT_SHORTCUTS.map((s) => ({ ...s }));
  private graphicsProfile: GraphicsPerfProfile = 'balanced';
  private background: BackgroundCustomization = {
    mode: 'theme',
    customColor: '#1a152e',
    customGradient: 'linear-gradient(135deg, #2a1b4e 0%, #10182b 100%)',
    overlayOpacity: 1
  };
  private isRecordingActive = false;
  private undoStack: WorkspaceLayoutState[] = [];
  private redoStack: WorkspaceLayoutState[] = [];
  private listeners = new Set<WorkspaceListener>();
  private broadcastHandler: WorkspaceBroadcastFn | null = null;
  private persistHandler: ((settings: UserSettingsData) => void) | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private closeDetachedHandler: ((windowId: string) => void) | null = null;

  constructor(initial?: WorkspaceLayoutState) {
    this.layout = initial ?? buildAllInOneLayout();
  }

  public setBroadcastHandler(cb: WorkspaceBroadcastFn): void {
    this.broadcastHandler = cb;
  }

  public setPersistHandler(
    cb: (settings: UserSettingsData) => void,
    closeDetachedCb?: (windowId: string) => void
  ): void {
    this.persistHandler = cb;
    this.closeDetachedHandler = closeDetachedCb ?? null;
  }

  public hydrateSettings(settings: UserSettingsData | null): void {
    if (!settings) return;
    if (Array.isArray(settings.customThemes)) {
      this.customThemes = settings.customThemes;
    }
    if (settings.themeId) this.themeId = settings.themeId;
    if (settings.graphicsProfile) this.graphicsProfile = settings.graphicsProfile;
    if (settings.background) {
      this.background = { ...this.background, ...settings.background };
    }
    if (Array.isArray(settings.shortcuts) && settings.shortcuts.length > 0) {
      // Merge saved bindings with any newly added default shortcuts
      const savedMap = new Map(settings.shortcuts.map((s) => [s.id, s.keys]));
      this.shortcuts = DEFAULT_SHORTCUTS.map((def) => ({
        ...def,
        keys: savedMap.has(def.id) ? normalizeShortcutString(savedMap.get(def.id) || def.keys) : def.keys
      }));
    }
    if (settings.lastLayout && settings.lastLayout.schemaVersion) {
      this.layout = {
        ...settings.lastLayout,
        detachedWindows: []
      };
    }
    this.emit(true, false);
  }

  public isArrangementLocked(): boolean {
    return (
      this.layout.workspaceLocked ||
      (this.isRecordingActive && this.layout.autoLockDuringRecording)
    );
  }

  public getSnapshot(): WorkspaceSnapshot {
    return {
      layout: this.layout,
      themeId: this.themeId,
      customThemes: this.customThemes,
      shortcuts: this.shortcuts,
      graphicsProfile: this.graphicsProfile,
      background: this.background,
      isRecordingActive: this.isRecordingActive,
      isArrangementLocked: this.isArrangementLocked(),
      canUndoLayout: this.undoStack.length > 0,
      canRedoLayout: this.redoStack.length > 0
    };
  }

  public subscribe(cb: WorkspaceListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  public syncDomTheme(): void {
    const theme = getThemeById(this.themeId, this.customThemes);
    const effectiveTheme =
      this.background.mode === 'solid'
        ? { ...theme, appBgGradient: this.background.customColor }
        : this.background.mode === 'gradient'
        ? { ...theme, appBgGradient: this.background.customGradient }
        : theme;

    let blur = effectiveTheme.backdropBlurPx;
    let reduceMotion = false;
    if (this.graphicsProfile === 'low_resource') {
      blur = Math.min(blur, 4);
      reduceMotion = true;
    } else if (
      this.graphicsProfile === 'recording_performance' ||
      (this.isRecordingActive && this.graphicsProfile !== 'max_quality')
    ) {
      blur = Math.min(blur, 6);
      reduceMotion = true;
    }
    applyThemeToDocument(effectiveTheme, blur, reduceMotion, this.background.overlayOpacity);
  }

  private schedulePersist(): void {
    if (!this.persistHandler) return;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistHandler?.({
        schemaVersion: 1,
        themeId: this.themeId,
        customThemes: this.customThemes,
        shortcuts: this.shortcuts,
        graphicsProfile: this.graphicsProfile,
        background: this.background,
        lastLayout: { ...this.layout, detachedWindows: [] }
      });
    }, 350);
  }

  private reconcileDetachedWindows(prev: WorkspaceLayoutState, next: WorkspaceLayoutState): void {
    if (!this.closeDetachedHandler) return;
    const nextIds = new Set(next.detachedWindows.map((d) => d.windowId));
    for (const d of prev.detachedWindows) {
      if (!nextIds.has(d.windowId)) {
        this.closeDetachedHandler(d.windowId);
      }
    }
  }

  private emit(broadcast = true, persist = true): void {
    this.syncDomTheme();
    const snap = this.getSnapshot();
    for (const cb of this.listeners) {
      try {
        cb(snap);
      } catch (err) {
        console.error('[WorkspaceStore listener error]', err);
      }
    }
    if (broadcast && this.broadcastHandler) {
      this.broadcastHandler(
        this.layout,
        this.themeId,
        this.graphicsProfile,
        this.customThemes,
        this.background,
        this.shortcuts
      );
    }
    if (persist) {
      this.schedulePersist();
    }
  }

  public applyRemoteState(
    layout: WorkspaceLayoutState,
    themeId: string,
    graphicsProfile: GraphicsPerfProfile,
    customThemes?: ThemeTokens[],
    background?: BackgroundCustomization,
    shortcuts?: ShortcutBinding[]
  ): void {
    // Allow mainRoot === null (all widgets floated/closed) — only ignore uninitialized placeholder
    if (
      layout &&
      (layout.mainRoot !== null ||
        layout.floating.length > 0 ||
        layout.minimized.length > 0 ||
        layout.detachedWindows.length > 0)
    ) {
      this.layout = layout;
    }
    if (Array.isArray(customThemes)) {
      this.customThemes = customThemes;
    }
    if (background) {
      this.background = { ...this.background, ...background };
    }
    if (Array.isArray(shortcuts) && shortcuts.length > 0) {
      this.shortcuts = shortcuts;
    }
    this.themeId = themeId || this.themeId;
    this.graphicsProfile = graphicsProfile || this.graphicsProfile;
    this.emit(false, false);
  }

  public setRecordingActive(active: boolean): void {
    if (this.isRecordingActive === active) return;
    this.isRecordingActive = active;
    this.emit(false, false);
  }

  private mutateLayout(
    recordUndo: boolean,
    fn: (curr: WorkspaceLayoutState) => WorkspaceLayoutState,
    persist = true
  ): boolean {
    const prev = this.layout;
    const next = fn(prev);
    if (next === prev) return false;

    if (recordUndo) {
      this.undoStack.push(prev);
      if (this.undoStack.length > MAX_LAYOUT_UNDO) this.undoStack.shift();
      this.redoStack = [];
    }
    this.layout = next;
    this.reconcileDetachedWindows(prev, next);
    this.emit(true, persist);
    return true;
  }

  public undoLayout(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    const curr = this.layout;
    this.redoStack.push(curr);
    this.layout = prev;
    this.reconcileDetachedWindows(curr, prev);
    this.emit(true, true);
    return true;
  }

  public redoLayout(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    const curr = this.layout;
    this.undoStack.push(curr);
    this.layout = next;
    this.reconcileDetachedWindows(curr, next);
    this.emit(true, true);
    return true;
  }

  public setTheme(themeId: string): void {
    if (this.themeId === themeId) return;
    this.themeId = themeId;
    this.emit(true, true);
  }

  public setGraphicsProfile(profile: GraphicsPerfProfile): void {
    if (this.graphicsProfile === profile) return;
    this.graphicsProfile = profile;
    this.emit(true, true);
  }

  public toggleEditMode(): void {
    this.mutateLayout(false, (l) => ({ ...l, editMode: !l.editMode }));
  }

  public toggleWorkspaceLocked(): void {
    this.mutateLayout(false, (l) => ({ ...l, workspaceLocked: !l.workspaceLocked }));
  }

  public toggleAutoLockDuringRecording(): void {
    this.mutateLayout(false, (l) => ({ ...l, autoLockDuringRecording: !l.autoLockDuringRecording }));
  }

  public toggleSidebar(): void {
    this.mutateLayout(false, (l) => ({ ...l, sidebarCollapsed: !l.sidebarCollapsed }));
  }

  public loadBuiltinPreset(presetId: string, mode: PartialRestoreMode = 'replace_all'): void {
    const found = BUILTIN_WORKSPACE_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    if (mode === 'theme_only') return;
    if (mode === 'add_missing_widgets') {
      const built = found.build();
      this.mutateLayout(true, (curr) => ({
        ...curr,
        mainRoot: mergeMissingWidgetsFromRoot(curr.mainRoot, built.mainRoot)
      }));
      return;
    }
    this.mutateLayout(true, () => found.build());
  }

  public loadPresetFile(preset: WorkspacePresetFile, mode: PartialRestoreMode = 'replace_all'): void {
    if (Array.isArray(preset.customThemes) && preset.customThemes.length > 0 && (mode === 'theme_only' || mode === 'replace_all')) {
      const builtinIds = new Set(BUILTIN_THEMES.map((t) => t.id));
      const merged = [...this.customThemes];
      for (const ct of preset.customThemes) {
        if (!ct?.id || builtinIds.has(ct.id)) continue;
        const idx = merged.findIndex((t) => t.id === ct.id);
        if (idx >= 0) merged[idx] = ct;
        else merged.push(ct);
      }
      this.customThemes = merged;
    }

    if (mode === 'theme_only') {
      if (preset.themeId) this.themeId = preset.themeId;
      if (preset.graphicsProfile) this.graphicsProfile = preset.graphicsProfile;
      if (preset.background) this.background = { ...this.background, ...preset.background };
      this.emit(true, true);
      return;
    }

    if (mode === 'add_missing_widgets' && preset.layout) {
      this.mutateLayout(true, (curr) => ({
        ...curr,
        mainRoot: mergeMissingWidgetsFromRoot(curr.mainRoot, preset.layout!.mainRoot)
      }));
      return;
    }

    if (preset.layout) {
      const safeLayout: WorkspaceLayoutState = {
        ...preset.layout,
        presetId: preset.id || preset.layout.presetId,
        presetName: preset.name || preset.layout.presetName,
        detachedWindows: []
      };
      this.mutateLayout(true, () => safeLayout);
    }
    if (mode === 'replace_all') {
      if (preset.themeId) this.themeId = preset.themeId;
      if (preset.graphicsProfile) this.graphicsProfile = preset.graphicsProfile;
      if (preset.background) this.background = { ...this.background, ...preset.background };
      this.emit(true, true);
    }
  }

  public setBackground(bg: Partial<BackgroundCustomization>): void {
    this.background = { ...this.background, ...bg };
    this.emit(true, true);
  }

  public saveCustomTheme(theme: ThemeTokens): ThemeTokens {
    const builtinIds = new Set(BUILTIN_THEMES.map((t) => t.id));
    let safeId = theme.id;
    if (!safeId || builtinIds.has(safeId)) {
      safeId = `custom_${Date.now().toString(36)}`;
    }
    const finalTheme: ThemeTokens = { ...theme, id: safeId };
    const idx = this.customThemes.findIndex((t) => t.id === finalTheme.id);
    if (idx >= 0) {
      this.customThemes = this.customThemes.map((t) => (t.id === finalTheme.id ? finalTheme : t));
    } else {
      this.customThemes = [...this.customThemes, finalTheme];
    }
    this.themeId = finalTheme.id;
    this.emit(true, true);
    return finalTheme;
  }

  public deleteCustomTheme(themeId: string): void {
    this.customThemes = this.customThemes.filter((t) => t.id !== themeId);
    if (this.themeId === themeId) this.themeId = 'iridescent_glass';
    this.emit(true, true);
  }

  public updateShortcut(id: string, keys: string): void {
    const norm = normalizeShortcutString(keys);
    this.shortcuts = this.shortcuts.map((s) => (s.id === id ? { ...s, keys: norm } : s));
    this.emit(true, true);
  }

  public resetShortcuts(): void {
    this.shortcuts = DEFAULT_SHORTCUTS.map((s) => ({ ...s }));
    this.emit(true, true);
  }

  public restoreDefaultWorkspace(): void {
    this.mutateLayout(true, () => buildAllInOneLayout());
  }

  /** Creates a brand-new instance of a multi-instance widget (e.g. Timeline, Mixer, Effects Rack). */
  public openNewWidgetInstance(widgetType: WidgetTypeId, linkedTrackId?: number | null): string {
    const leaf = createWidgetLeaf(widgetType, { linkedTrackId: linkedTrackId ?? null });
    this.mutateLayout(true, (l) => {
      const base = l.maximized ? toggleInternalMaximize(l, l.maximized.widgetId) : l;
      return {
        ...base,
        mainRoot: dockWidgetInTree(base.mainRoot, leaf, null, 'edge-right')
      };
    });
    return leaf.id;
  }

  /**
   * Opens a widget or brings an existing instance visibly to the foreground:
   * - Unmaximizes if a different widget is currently maximized (preserving edits)
   * - Switches the active tab if docked inside an inactive TabGroup
   * - Brings floating panels to front
   * - Restores minimized panels from the shelf
   * - Focuses detached OS windows via Electron WindowManager
   */
  public openOrFocusWidget(widgetType: WidgetTypeId): string {
    const l = this.layout;

    // 1. Check detached OS windows
    for (const det of l.detachedWindows) {
      const detId = findFirstByType(det.root, widgetType);
      if (detId) {
        void (typeof window !== 'undefined' ? window.vbApi?.openDetachedWindow(det) : undefined);
        return detId;
      }
    }

    // 2. Check floating panels -> bring to front
    const floatingHit = l.floating.find((f) => f.widget.widgetType === widgetType);
    if (floatingHit) {
      this.updateFloatingPanel(floatingHit.widget.id, { bringToFront: true });
      return floatingHit.widget.id;
    }

    // 3. Check minimized shelf -> restore (and unmaximize first if needed)
    const minHit = l.minimized.find((m) => m.widget.widgetType === widgetType);
    if (minHit) {
      this.mutateLayout(true, (curr) => {
        const base = curr.maximized ? toggleInternalMaximize(curr, curr.maximized.widgetId) : curr;
        return restoreMinimizedWidget(base, minHit.widget.id);
      });
      return minHit.widget.id;
    }

    // 4. Check currently visible mainRoot
    const visibleHit = findFirstByType(l.mainRoot, widgetType);
    if (visibleHit) {
      const tabInfo = findTabGroupContaining(l.mainRoot, visibleHit);
      if (tabInfo && !tabInfo.isActive) {
        this.selectTab(tabInfo.groupId, visibleHit);
      }
      return visibleHit;
    }

    // 5. Check snapshotMainRoot while another widget is maximized!
    if (l.maximized) {
      const hiddenHit = findFirstByType(l.maximized.snapshotMainRoot, widgetType);
      if (hiddenHit) {
        this.mutateLayout(true, (curr) => {
          const restored = curr.maximized
            ? toggleInternalMaximize(curr, curr.maximized.widgetId)
            : curr;
          const tabInfo = findTabGroupContaining(restored.mainRoot, hiddenHit);
          if (tabInfo && !tabInfo.isActive) {
            return {
              ...restored,
              mainRoot: setActiveTabInNode(restored.mainRoot, tabInfo.groupId, hiddenHit)
            };
          }
          return restored;
        });
        return hiddenHit;
      }
    }

    // 6. Otherwise open & dock cleanly into the main TabGroup (prevents crushing layout into tiny splits!)
    const leaf = createWidgetLeaf(widgetType);
    this.mutateLayout(true, (curr) => {
      const base = curr.maximized ? toggleInternalMaximize(curr, curr.maximized.widgetId) : curr;
      const tabGroup = findLargestTabGroupId(base.mainRoot);
      return {
        ...base,
        mainRoot: tabGroup
          ? dockWidgetInTree(base.mainRoot, leaf, tabGroup.id, 'center')
          : dockWidgetInTree(base.mainRoot, leaf, null, 'edge-right')
      };
    });
    return leaf.id;
  }

  public dockWidget(widgetId: string, targetId: string | null, zone: DockDropZone): void {
    if (this.isArrangementLocked()) return;
    this.mutateLayout(true, (l) => {
      const loc = locateWidgetInWorkspace(l, widgetId);
      if (!loc || loc.widget.locked) return l;
      // Preserve target when dragging a tab out of a 2-tab group whose groupId collapses on removal
      let remappedTarget = targetId;
      if (targetId && l.mainRoot) {
        const tg = findTabGroupContaining(l.mainRoot, widgetId);
        if (tg && tg.groupId === targetId) {
          const groupWidgets = collectWidgets(l.mainRoot);
          void groupWidgets;
          const findGroupNode = (n: DockNode | null): DockNode | null => {
            if (!n) return null;
            if (n.id === targetId) return n;
            if (n.kind === 'split') {
              for (const c of n.children) {
                const hit = findGroupNode(c);
                if (hit) return hit;
              }
            }
            return null;
          };
          const gn = findGroupNode(l.mainRoot);
          if (gn && gn.kind === 'tabs' && gn.tabs.length === 2) {
            const sibling = gn.tabs.find((t) => t.id !== widgetId);
            if (sibling) remappedTarget = sibling.id;
          }
        }
      }
      const { state: cleaned, removed } = removeWidgetAnywhere(l, widgetId);
      if (!removed) return l;
      return {
        ...cleaned,
        mainRoot: dockWidgetInTree(cleaned.mainRoot, removed, remappedTarget, zone)
      };
    });
  }

  public resizeSplit(splitId: string, dividerIndex: number, deltaFraction: number): void {
    if (this.isArrangementLocked() || !Number.isFinite(deltaFraction)) return;
    this.mutateLayout(
      false,
      (l) => ({
        ...l,
        mainRoot: resizeSplitInNode(l.mainRoot, splitId, dividerIndex, deltaFraction)
      }),
      false
    );
  }

  public commitResizeUndoSnapshot(prevLayout: WorkspaceLayoutState): void {
    if (prevLayout === this.layout) return;
    this.undoStack.push(prevLayout);
    if (this.undoStack.length > MAX_LAYOUT_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this.emit(true, true);
  }

  public selectTab(tabGroupId: string, widgetId: string): void {
    this.mutateLayout(false, (l) => {
      const nextRoot = setActiveTabInNode(l.mainRoot, tabGroupId, widgetId);
      return nextRoot === l.mainRoot ? l : { ...l, mainRoot: nextRoot };
    });
  }

  public closeWidget(widgetId: string): void {
    if (this.isArrangementLocked()) return;
    this.mutateLayout(true, (l) => {
      const loc = locateWidgetInWorkspace(l, widgetId);
      if (!loc || loc.widget.locked || loc.widget.pinned) return l;
      const res = removeWidgetAnywhere(l, widgetId);
      return res.removed ? res.state : l;
    });
  }

  public minimizeWidget(widgetId: string): void {
    if (this.isArrangementLocked()) return;
    this.mutateLayout(true, (l) => {
      const loc = locateWidgetInWorkspace(l, widgetId);
      if (!loc || loc.widget.locked) return l;
      return minimizeWidgetInWorkspace(l, widgetId);
    });
  }

  public restoreMinimized(widgetId: string): void {
    this.mutateLayout(true, (l) => restoreMinimizedWidget(l, widgetId));
  }

  public toggleMaximize(widgetId: string): void {
    this.mutateLayout(true, (l) => toggleInternalMaximize(l, widgetId));
  }

  public floatWidget(widgetId: string): void {
    if (this.isArrangementLocked()) return;
    this.mutateLayout(true, (l) => {
      const loc = locateWidgetInWorkspace(l, widgetId);
      if (!loc || loc.widget.locked) return l;
      const next = floatWidgetInWorkspace(l, widgetId);
      return next === l ? l : { ...next, floating: normalizeFloatingZ(next.floating) };
    });
  }

  public updateFloatingPanel(
    widgetId: string,
    patch: { x?: number; y?: number; width?: number; height?: number; bringToFront?: boolean },
    persist = false
  ): void {
    this.mutateLayout(
      false,
      (l) => {
        const target = l.floating.find((f) => f.widget.id === widgetId);
        if (!target) return l;
        const maxZ = l.floating.reduce((m, f) => Math.max(m, f.zIndex), 10);
        const needFront = Boolean(patch.bringToFront && target.zIndex < maxZ);
        const nextX = patch.x !== undefined ? patch.x : target.x;
        const nextY = patch.y !== undefined ? patch.y : target.y;
        const nextW = patch.width !== undefined ? patch.width : target.width;
        const nextH = patch.height !== undefined ? patch.height : target.height;
        if (!needFront && nextX === target.x && nextY === target.y && nextW === target.width && nextH === target.height) {
          return l;
        }
        const updated = l.floating.map((f) =>
          f.widget.id === widgetId
            ? {
                ...f,
                x: nextX,
                y: nextY,
                width: nextW,
                height: nextH,
                zIndex: needFront ? maxZ + 1 : f.zIndex
              }
            : f
        );
        return { ...l, floating: normalizeFloatingZ(updated) };
      },
      persist
    );
  }

  public redockFloating(widgetId: string): void {
    this.dockWidget(widgetId, null, 'edge-right');
  }

  public toggleWidgetPin(widgetId: string): void {
    this.mutateLayout(false, (l) =>
      updateWidgetAnywhere(l, widgetId, (w) => ({ ...w, pinned: !w.pinned }))
    );
  }

  public toggleWidgetLock(widgetId: string): void {
    this.mutateLayout(false, (l) =>
      updateWidgetAnywhere(l, widgetId, (w) => ({ ...w, locked: !w.locked }))
    );
  }

  public setComplexity(widgetId: string, complexity: WidgetComplexity): void {
    this.mutateLayout(false, (l) => setWidgetComplexity(l, widgetId, complexity));
  }

  public popoutWidgetToWindow(widgetId: string): DetachedWindowState | null {
    if (this.isArrangementLocked()) return null;
    let created: DetachedWindowState | null = null;
    this.mutateLayout(true, (l) => {
      const loc = locateWidgetInWorkspace(l, widgetId);
      if (!loc || loc.widget.locked) return l;
      const { state: cleaned, removed } = removeWidgetAnywhere(l, widgetId);
      if (!removed) return l;
      const winId = nextLayoutId('win');
      created = {
        windowId: winId,
        mode: 'popout',
        root: removed,
        bounds: { x: 140, y: 120, width: 640, height: 480 },
        title: removed.title ?? removed.widgetType
      };
      return {
        ...cleaned,
        detachedWindows: [...cleaned.detachedWindows, created]
      };
    });
    return created;
  }

  public handleDetachedWindowClosed(windowId: string, redock = true): void {
    this.mutateLayout(true, (l) => {
      const win = l.detachedWindows.find((d) => d.windowId === windowId);
      if (!win) return l;
      const nextDetached = l.detachedWindows.filter((d) => d.windowId !== windowId);
      let nextMain = l.mainRoot;
      if (redock) {
        const leaves = collectWidgets(win.root);
        for (const leaf of leaves) {
          nextMain = dockWidgetInTree(nextMain, leaf, null, 'edge-right');
        }
      }
      return {
        ...l,
        mainRoot: nextMain,
        detachedWindows: nextDetached
      };
    });
  }

  public updateDetachedWindowBounds(
    windowId: string,
    bounds: DetachedWindowState['bounds'],
    displayId?: number
  ): void {
    this.mutateLayout(false, (l) => ({
      ...l,
      detachedWindows: l.detachedWindows.map((d) =>
        d.windowId === windowId ? { ...d, bounds, displayId } : d
      )
    }));
  }
}

export const workspaceStore = new WorkspaceStore();
