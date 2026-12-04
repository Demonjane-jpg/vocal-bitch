import type {
  BackgroundCustomization,
  DetachedWindowState,
  DockDropZone,
  GraphicsPerfProfile,
  PartialRestoreMode,
  ShortcutBinding,
  WidgetComplexity,
  WidgetTypeId,
  WorkspaceLayoutState,
  WorkspacePresetFile
} from '../../shared/workspaceTypes';
import type { ThemeTokens } from '../../shared/themeTypes';
import {
  BUILTIN_WORKSPACE_PRESETS,
  buildAllInOneLayout
} from '../workspace/defaultPresets';
import {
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
import { applyThemeToDocument, getThemeById } from '../theme/themes';

const MAX_LAYOUT_UNDO = 60;

export const DEFAULT_SHORTCUTS: ShortcutBinding[] = [
  { id: 'play_pause', label: 'Play / Pause', keys: 'Space' },
  { id: 'command_palette', label: 'Command Palette', keys: 'Ctrl+K' },
  { id: 'project_undo', label: 'Undo Project Edit', keys: 'Ctrl+Z' },
  { id: 'project_redo', label: 'Redo Project Edit', keys: 'Ctrl+Y' },
  { id: 'layout_undo', label: 'Undo Layout Change', keys: 'Ctrl+Alt+Z' },
  { id: 'layout_redo', label: 'Redo Layout Change', keys: 'Ctrl+Alt+Y' },
  { id: 'exit_maximize', label: 'Restore Maximized Widget', keys: 'Escape' }
];

export function findShortcutConflicts(bindings: ShortcutBinding[]): string[] {
  const seen = new Map<string, string[]>();
  for (const b of bindings) {
    const norm = b.keys.trim().toLowerCase();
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

export interface WorkspaceSnapshot {
  layout: WorkspaceLayoutState;
  themeId: string;
  customThemes: ThemeTokens[];
  shortcuts: ShortcutBinding[];
  graphicsProfile: GraphicsPerfProfile;
  background: BackgroundCustomization;
  isRecordingActive: boolean;
  canUndoLayout: boolean;
  canRedoLayout: boolean;
}

type WorkspaceListener = (snap: WorkspaceSnapshot) => void;

export class WorkspaceStore {
  private layout: WorkspaceLayoutState;
  private themeId = 'iridescent_glass';
  private customThemes: ThemeTokens[] = [];
  private shortcuts: ShortcutBinding[] = [...DEFAULT_SHORTCUTS];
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
  private broadcastHandler:
    | ((layout: WorkspaceLayoutState, themeId: string, gp: GraphicsPerfProfile, customThemes: ThemeTokens[]) => void)
    | null = null;

  constructor(initial?: WorkspaceLayoutState) {
    this.layout = initial ?? buildAllInOneLayout();
  }

  public setBroadcastHandler(
    cb: (layout: WorkspaceLayoutState, themeId: string, gp: GraphicsPerfProfile, customThemes: ThemeTokens[]) => void
  ): void {
    this.broadcastHandler = cb;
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
    applyThemeToDocument(effectiveTheme, blur, reduceMotion);
  }

  private emit(broadcast = true): void {
    this.syncDomTheme();
    const snap = this.getSnapshot();
    for (const cb of this.listeners) cb(snap);
    if (broadcast && this.broadcastHandler) {
      this.broadcastHandler(this.layout, this.themeId, this.graphicsProfile, this.customThemes);
    }
  }

  public applyRemoteState(
    layout: WorkspaceLayoutState,
    themeId: string,
    graphicsProfile: GraphicsPerfProfile,
    customThemes?: ThemeTokens[]
  ): void {
    if (layout && layout.mainRoot) {
      this.layout = layout;
    }
    if (customThemes) {
      this.customThemes = customThemes;
    }
    this.themeId = themeId || this.themeId;
    this.graphicsProfile = graphicsProfile || this.graphicsProfile;
    this.emit(false);
  }

  public setRecordingActive(active: boolean): void {
    if (this.isRecordingActive === active) return;
    this.isRecordingActive = active;
    this.emit(false);
  }

  private mutateLayout(recordUndo: boolean, fn: (curr: WorkspaceLayoutState) => WorkspaceLayoutState): void {
    if (recordUndo) {
      this.undoStack.push(this.layout);
      if (this.undoStack.length > MAX_LAYOUT_UNDO) this.undoStack.shift();
      this.redoStack = [];
    }
    this.layout = fn(this.layout);
    this.emit(true);
  }

  public undoLayout(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(this.layout);
    this.layout = prev;
    this.emit(true);
    return true;
  }

  public redoLayout(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.layout);
    this.layout = next;
    this.emit(true);
    return true;
  }

  public setTheme(themeId: string): void {
    this.themeId = themeId;
    this.emit(true);
  }

  public setGraphicsProfile(profile: GraphicsPerfProfile): void {
    this.graphicsProfile = profile;
    this.emit(true);
  }

  public toggleEditMode(): void {
    this.mutateLayout(false, (l) => ({ ...l, editMode: !l.editMode }));
  }

  public toggleWorkspaceLocked(): void {
    this.mutateLayout(false, (l) => ({ ...l, workspaceLocked: !l.workspaceLocked }));
  }

  public toggleSidebar(): void {
    this.mutateLayout(false, (l) => ({ ...l, sidebarCollapsed: !l.sidebarCollapsed }));
  }

  public loadBuiltinPreset(presetId: string): void {
    const found = BUILTIN_WORKSPACE_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    this.mutateLayout(true, () => found.build());
  }

  public loadPresetFile(preset: WorkspacePresetFile, mode: PartialRestoreMode = 'replace_all'): void {
    if (mode === 'theme_only') {
      if (preset.themeId) this.themeId = preset.themeId;
      if (preset.graphicsProfile) this.graphicsProfile = preset.graphicsProfile;
      if (preset.background) this.background = preset.background;
      this.emit(true);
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
      this.mutateLayout(true, () => preset.layout!);
    }
    if (mode === 'replace_all') {
      if (preset.themeId) this.themeId = preset.themeId;
      if (preset.graphicsProfile) this.graphicsProfile = preset.graphicsProfile;
      if (preset.background) this.background = preset.background;
      this.emit(true);
    }
  }

  public setBackground(bg: Partial<BackgroundCustomization>): void {
    this.background = { ...this.background, ...bg };
    this.emit(true);
  }

  public saveCustomTheme(theme: ThemeTokens): void {
    const idx = this.customThemes.findIndex((t) => t.id === theme.id);
    if (idx >= 0) {
      this.customThemes = this.customThemes.map((t) => (t.id === theme.id ? theme : t));
    } else {
      this.customThemes = [...this.customThemes, theme];
    }
    this.themeId = theme.id;
    this.emit(true);
  }

  public deleteCustomTheme(themeId: string): void {
    this.customThemes = this.customThemes.filter((t) => t.id !== themeId);
    if (this.themeId === themeId) this.themeId = 'iridescent_glass';
    this.emit(true);
  }

  public updateShortcut(id: string, keys: string): void {
    this.shortcuts = this.shortcuts.map((s) => (s.id === id ? { ...s, keys } : s));
    this.emit(false);
  }

  public resetShortcuts(): void {
    this.shortcuts = [...DEFAULT_SHORTCUTS];
    this.emit(false);
  }

  public restoreDefaultWorkspace(): void {
    this.mutateLayout(true, () => buildAllInOneLayout());
  }

  public openOrFocusWidget(widgetType: WidgetTypeId): string {
    // Locate existing widget of this type if open or minimized
    const checkAll = (l: WorkspaceLayoutState): string | null => {
      const checkNode = (n: WorkspaceLayoutState['mainRoot']): string | null => {
        if (!n) return null;
        if (n.kind === 'widget') return n.widgetType === widgetType ? n.id : null;
        if (n.kind === 'tabs') return n.tabs.find((t) => t.widgetType === widgetType)?.id ?? null;
        for (const c of n.children) {
          const hit = checkNode(c);
          if (hit) return hit;
        }
        return null;
      };
      const docked = checkNode(l.mainRoot);
      if (docked) return docked;
      const fl = l.floating.find((f) => f.widget.widgetType === widgetType);
      if (fl) return fl.widget.id;
      const min = l.minimized.find((m) => m.widget.widgetType === widgetType);
      if (min) return min.widget.id;
      return null;
    };

    const existingId = checkAll(this.layout);
    if (existingId) {
      if (this.layout.minimized.some((m) => m.widget.id === existingId)) {
        this.mutateLayout(true, (l) => restoreMinimizedWidget(l, existingId));
      }
      return existingId;
    }

    const leaf = createWidgetLeaf(widgetType);
    this.mutateLayout(true, (l) => ({
      ...l,
      mainRoot: dockWidgetInTree(l.mainRoot, leaf, null, 'edge-right')
    }));
    return leaf.id;
  }

  public dockWidget(widgetId: string, targetId: string | null, zone: DockDropZone): void {
    if (this.layout.workspaceLocked || (this.isRecordingActive && this.layout.autoLockDuringRecording)) return;
    this.mutateLayout(true, (l) => {
      const loc = locateWidgetInWorkspace(l, widgetId);
      if (!loc || loc.widget.locked) return l;
      const { state: cleaned, removed } = removeWidgetAnywhere(l, widgetId);
      if (!removed) return l;
      return {
        ...cleaned,
        mainRoot: dockWidgetInTree(cleaned.mainRoot, removed, targetId, zone)
      };
    });
  }

  public resizeSplit(splitId: string, dividerIndex: number, deltaFraction: number): void {
    this.mutateLayout(false, (l) => ({
      ...l,
      mainRoot: resizeSplitInNode(l.mainRoot, splitId, dividerIndex, deltaFraction)
    }));
  }

  public commitResizeUndoSnapshot(prevLayout: WorkspaceLayoutState): void {
    this.undoStack.push(prevLayout);
    if (this.undoStack.length > MAX_LAYOUT_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this.emit(true);
  }

  public selectTab(tabGroupId: string, widgetId: string): void {
    this.mutateLayout(false, (l) => ({
      ...l,
      mainRoot: setActiveTabInNode(l.mainRoot, tabGroupId, widgetId)
    }));
  }

  public closeWidget(widgetId: string): void {
    this.mutateLayout(true, (l) => removeWidgetAnywhere(l, widgetId).state);
  }

  public minimizeWidget(widgetId: string): void {
    this.mutateLayout(true, (l) => minimizeWidgetInWorkspace(l, widgetId));
  }

  public restoreMinimized(widgetId: string): void {
    this.mutateLayout(true, (l) => restoreMinimizedWidget(l, widgetId));
  }

  public toggleMaximize(widgetId: string): void {
    this.mutateLayout(true, (l) => toggleInternalMaximize(l, widgetId));
  }

  public floatWidget(widgetId: string): void {
    this.mutateLayout(true, (l) => floatWidgetInWorkspace(l, widgetId));
  }

  public updateFloatingPanel(
    widgetId: string,
    patch: { x?: number; y?: number; width?: number; height?: number; bringToFront?: boolean }
  ): void {
    this.mutateLayout(false, (l) => {
      const maxZ = l.floating.reduce((m, f) => Math.max(m, f.zIndex), 10);
      return {
        ...l,
        floating: l.floating.map((f) =>
          f.widget.id === widgetId
            ? {
                ...f,
                x: patch.x ?? f.x,
                y: patch.y ?? f.y,
                width: patch.width ?? f.width,
                height: patch.height ?? f.height,
                zIndex: patch.bringToFront ? maxZ + 1 : f.zIndex
              }
            : f
        )
      };
    });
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
    let created: DetachedWindowState | null = null;
    this.mutateLayout(true, (l) => {
      const { state: cleaned, removed } = removeWidgetAnywhere(l, widgetId);
      if (!removed) return l;
      const winId = nextLayoutId('win');
      created = {
        windowId: winId,
        mode: 'popout',
        root: removed,
        bounds: { x: 140, y: 120, width: 620, height: 460 },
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
      if (redock && win.root.kind === 'widget') {
        nextMain = dockWidgetInTree(nextMain, win.root, null, 'edge-right');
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
