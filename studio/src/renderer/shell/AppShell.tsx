import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  AudioWaveform,
  Bot,
  Brush,
  FilePlus2,
  FileText,
  Film,
  FolderArchive,
  FolderOpen,
  HelpCircle,
  Layers,
  LayoutGrid,
  Lock,
  Mic,
  Music,
  Music2,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  SaveAll,
  Search,
  Settings,
  ShieldCheck,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  Split,
  Square,
  Undo2,
  Unlock,
  UserCheck,
  Users,
  Volume2,
  Wand2
} from 'lucide-react';
import type { EngineStatusPayload } from '../../shared/ipcTypes';
import type { WorkspacePresetFile } from '../../shared/workspaceTypes';
import { toEngineGraphPayload } from '../App';
import { projectStore } from '../stores/projectStore';
import {
  eventToShortcutString,
  normalizeShortcutString,
  workspaceStore
} from '../stores/workspaceStore';
import { telemetryStore } from '../stores/telemetryStore';
import { DockContainer } from '../workspace/DockContainer';
import { FloatingLayer } from '../workspace/FloatingLayer';
import { MinimizeShelf } from '../workspace/MinimizeShelf';
import { BUILTIN_WORKSPACE_PRESETS } from '../workspace/defaultPresets';
import { BUILTIN_THEMES } from '../theme/themes';
import { CommandPalette } from './CommandPalette';

interface AppShellProps {
  engineStatus?: EngineStatusPayload;
  onEngineStatusChange?: (status: EngineStatusPayload) => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export const AppShell: React.FC<AppShellProps> = ({
  engineStatus = { running: true },
  onEngineStatusChange
}) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [wsSnap, setWsSnap] = useState(() => workspaceStore.getSnapshot());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [savedPresets, setSavedPresets] = useState<WorkspacePresetFile[]>([]);
  const [restartingEngine, setRestartingEngine] = useState(false);
  const autosaveInFlight = useRef(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setStatusNotice(null);
      noticeTimerRef.current = null;
    }, 7000);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => workspaceStore.subscribe(setWsSnap), []);

  const refreshSavedPresets = useCallback(async () => {
    if (!window.vbApi) return;
    try {
      const list = await window.vbApi.listWorkspacePresets();
      if (Array.isArray(list)) setSavedPresets(list);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshSavedPresets();
  }, [refreshSavedPresets, wsSnap.layout.presetId]);

  const confirmDiscardIfDirty = useCallback((actionLabel: string): boolean => {
    if (!projectStore.getSnapshot().isDirty) return true;
    return window.confirm(`You have unsaved project changes. Discard them and ${actionLabel}?`);
  }, []);

  const handleNewProject = useCallback(async () => {
    if (!confirmDiscardIfDirty('start a new project')) return;
    if (projectStore.getActiveRecording()) {
      await projectStore.stopAndCommitRecording().catch(() => undefined);
    }
    if (!window.vbApi) return;
    try {
      const created = await window.vbApi.newProject('Untitled Vocal Project');
      projectStore.loadProject(created.project, created.projectDir);
      showNotice('Created new project.');
    } catch (err) {
      showNotice(`New project failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [confirmDiscardIfDirty, showNotice]);

  const handleOpenProject = useCallback(async () => {
    if (!window.vbApi) return;
    if (!confirmDiscardIfDirty('open another project')) return;
    try {
      const loaded = await window.vbApi.openProjectDialog();
      if (!loaded) return;
      const missing: string[] = [];
      for (const asset of Object.values(loaded.project.assets || {})) {
        if (!asset.absolutePath) {
          missing.push(asset.name || asset.sourceId);
          continue;
        }
        try {
          await window.vbApi.engineCall('audio.loadSource', {
            sourceId: asset.sourceId,
            filePath: asset.absolutePath
          });
        } catch {
          missing.push(asset.name || asset.relativePath || asset.sourceId);
        }
      }
      projectStore.loadProject(loaded.project, loaded.projectDir);
      if (loaded.recoveredFromBackup) {
        showNotice('Recovered project from newest backup (project.json was corrupt).');
      } else if (loaded.recoveredCrash) {
        showNotice(
          missing.length > 0
            ? `Recovered session (${missing.length} missing audio file(s): ${missing.slice(0, 2).join(', ')})`
            : 'Recovered project session from previous unexpected exit.'
        );
      } else if (missing.length > 0) {
        showNotice(`Opened with ${missing.length} missing audio file(s): ${missing.slice(0, 3).join(', ')}`);
      } else {
        showNotice(`Opened ${loaded.project.name}`);
      }
    } catch (err) {
      showNotice(`Open failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [confirmDiscardIfDirty, showNotice]);

  const handleSaveProject = useCallback(
    async (saveAs = false) => {
      if (!window.vbApi) return;
      try {
        const snap = projectStore.getSnapshot();
        const savedRef = snap.project;
        const res = await window.vbApi.saveProject(savedRef, snap.projectDir, saveAs, true);
        if (res) {
          projectStore.markSaved(res.projectDir, res.savedAt, res.project, savedRef);
          showNotice(`Saved to ${res.projectDir}`);
        }
      } catch (err) {
        showNotice(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [showNotice]
  );

  const handleStopAll = useCallback(async () => {
    try {
      const res = await projectStore.stopAndCommitRecording();
      if (res.message) showNotice(res.message);
    } catch (err) {
      showNotice(`Stop error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [showNotice]);

  const handleRestartEngine = useCallback(async () => {
    if (!window.vbApi?.restartEngine || restartingEngine) return;
    setRestartingEngine(true);
    try {
      const st = await window.vbApi.restartEngine();
      onEngineStatusChange?.(st);
      if (st.running) {
        await window.vbApi.engineCall('project.syncGraph', toEngineGraphPayload(projectStore.getSnapshot().project));
        showNotice('Audio engine restarted and project graph re-synced.');
      }
    } catch (err) {
      showNotice(`Restart failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRestartingEngine(false);
    }
  }, [onEngineStatusChange, restartingEngine, showNotice]);

  // Dynamic keyboard shortcut dispatcher backed by workspaceStore.shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      // Pause global shortcuts while the user is recording a custom keybinding
      if (targetEl?.closest('[data-vb-shortcut-capture="true"]')) return;

      const pressed = eventToShortcutString(e);
      if (!pressed) return;

      const editable = isEditableTarget(e.target);
      const shortcuts = workspaceStore.getSnapshot().shortcuts;
      const matchId = (id: string, fallback: string) => {
        const b = shortcuts.find((s) => s.id === id);
        const norm = normalizeShortcutString(b ? b.keys : fallback);
        return norm.length > 0 && norm === pressed;
      };

      if (matchId('command_palette', 'Ctrl+K')) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (matchId('exit_maximize', 'Escape')) {
        if (paletteOpen) {
          setPaletteOpen(false);
          return;
        }
        const curr = workspaceStore.getSnapshot().layout;
        if (curr.maximized) {
          workspaceStore.toggleMaximize(curr.maximized.widgetId);
        }
        return;
      }
      if (matchId('save_project_as', 'Ctrl+Shift+S')) {
        e.preventDefault();
        void handleSaveProject(true);
        return;
      }
      if (matchId('save_project', 'Ctrl+S')) {
        e.preventDefault();
        void handleSaveProject(false);
        return;
      }
      if (matchId('open_project', 'Ctrl+O')) {
        e.preventDefault();
        void handleOpenProject();
        return;
      }
      if (matchId('layout_undo', 'Ctrl+Alt+Z')) {
        e.preventDefault();
        workspaceStore.undoLayout();
        return;
      }
      if (matchId('layout_redo', 'Ctrl+Alt+Y')) {
        e.preventDefault();
        workspaceStore.redoLayout();
        return;
      }

      if (editable) return;

      if (pressed === 'Ctrl+Shift+Z' || matchId('project_redo', 'Ctrl+Y')) {
        e.preventDefault();
        projectStore.redo();
        return;
      }
      if (matchId('project_undo', 'Ctrl+Z')) {
        e.preventDefault();
        projectStore.undo();
        return;
      }
      if (matchId('play_pause', 'Space')) {
        e.preventDefault();
        const t = telemetryStore.get();
        if (t.isRecording || projectStore.getActiveRecording()) {
          void handleStopAll();
        } else if (t.isPlaying) {
          window.vbApi?.engineCall('transport.pause').catch(() => undefined);
        } else {
          window.vbApi?.engineCall('transport.play').catch(() => undefined);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleOpenProject, handleSaveProject, handleStopAll, paletteOpen]);

  // Reflect recording state in WorkspaceStore so performance profiles react automatically
  useEffect(() => {
    return telemetryStore.subscribe((t) => {
      workspaceStore.setRecordingActive(t.isRecording);
    });
  }, []);

  // Periodic autosave every 60s when project already has a folder and unsaved edits
  useEffect(() => {
    const id = setInterval(async () => {
      if (autosaveInFlight.current || !window.vbApi) return;
      const snap = projectStore.getSnapshot();
      if (!snap.isDirty || !snap.projectDir) return;
      autosaveInFlight.current = true;
      const savedRef = snap.project;
      try {
        // createBackup=false avoids flooding the 10-slot manual backup ring with idle autosaves
        const res = await window.vbApi.saveProject(savedRef, snap.projectDir, false, false);
        if (res) {
          projectStore.markSaved(res.projectDir, res.savedAt, res.project, savedRef);
          showNotice(`Autosaved at ${new Date().toLocaleTimeString()}`);
        }
      } catch {
        // ignore transient autosave failure
      } finally {
        autosaveInFlight.current = false;
      }
    }, 60000);
    return () => clearInterval(id);
  }, [showNotice]);

  const handlePresetSelect = (value: string) => {
    if (BUILTIN_WORKSPACE_PRESETS.some((p) => p.id === value)) {
      workspaceStore.loadBuiltinPreset(value);
      return;
    }
    const custom = savedPresets.find((p) => p.id === value);
    if (custom) {
      workspaceStore.loadPresetFile(custom, 'replace_all');
    }
  };

  const navItems = [
    { label: 'Studio', icon: <LayoutGrid size={15} />, action: () => workspaceStore.loadBuiltinPreset('all_in_one') },
    { label: 'Record', icon: <Mic size={15} />, action: () => workspaceStore.openOrFocusWidget('record') },
    { label: 'Takes', icon: <Layers size={15} />, action: () => workspaceStore.openOrFocusWidget('take_comp') },
    { label: 'Edit', icon: <AudioWaveform size={15} />, action: () => workspaceStore.openOrFocusWidget('timeline') },
    { label: 'Pitch', icon: <Music size={15} />, action: () => workspaceStore.openOrFocusWidget('pitch_editor') },
    { label: 'Harmony', icon: <Users size={15} />, action: () => workspaceStore.openOrFocusWidget('harmony_doubler') },
    { label: 'Effects', icon: <Sparkles size={15} />, action: () => workspaceStore.openOrFocusWidget('effects_rack') },
    { label: 'Lyrics', icon: <FileText size={15} />, action: () => workspaceStore.openOrFocusWidget('lyrics') },
    { label: 'Mix', icon: <Sliders size={15} />, action: () => workspaceStore.openOrFocusWidget('mixer') },
    { label: 'Master', icon: <SlidersHorizontal size={15} />, action: () => workspaceStore.openOrFocusWidget('mastering') },
    { label: 'Analyze', icon: <Activity size={15} />, action: () => workspaceStore.openOrFocusWidget('song_analyzer') },
    { label: 'Stems', icon: <Split size={15} />, action: () => workspaceStore.openOrFocusWidget('stem_separator') },
    { label: 'AI Tools', icon: <Wand2 size={15} />, action: () => workspaceStore.openOrFocusWidget('ai_generate') },
    { label: 'Remix', icon: <RefreshCw size={15} />, action: () => workspaceStore.openOrFocusWidget('ai_remix_studio') },
    { label: 'Producer', icon: <Bot size={15} />, action: () => workspaceStore.openOrFocusWidget('ai_producer') },
    { label: 'Voices', icon: <UserCheck size={15} />, action: () => workspaceStore.openOrFocusWidget('voice_profiles') },
    { label: 'LoRA', icon: <ShieldCheck size={15} />, action: () => workspaceStore.openOrFocusWidget('lora_studio') },
    { label: 'Practice', icon: <Music2 size={15} />, action: () => workspaceStore.openOrFocusWidget('vocal_practice') },
    { label: 'MIDI', icon: <Music size={15} />, action: () => workspaceStore.openOrFocusWidget('midi_studio') },
    { label: 'SFX/TTS', icon: <Volume2 size={15} />, action: () => workspaceStore.openOrFocusWidget('sound_speech_studio') },
    { label: 'Visuals', icon: <Film size={15} />, action: () => workspaceStore.openOrFocusWidget('lyric_visuals') },
    { label: 'Live', icon: <Radio size={15} />, action: () => workspaceStore.openOrFocusWidget('live_performance') },
    { label: 'Templates', icon: <FolderArchive size={15} />, action: () => workspaceStore.openOrFocusWidget('project_templates') },
    { label: 'Themes', icon: <Palette size={15} />, action: () => workspaceStore.openOrFocusWidget('workspace_settings') },
    { label: 'Theme Maker', icon: <Brush size={15} />, action: () => workspaceStore.openOrFocusWidget('theme_creator') },
    { label: 'Audio Setup', icon: <Settings size={15} />, action: () => workspaceStore.openOrFocusWidget('audio_device') },
    { label: 'Help', icon: <HelpCircle size={15} />, action: () => workspaceStore.openOrFocusWidget('shortcuts_guide') }
  ];

  const subtitleText = `${projSnap.project.name}${projSnap.isDirty ? ' •' : ''}${
    statusNotice ? ` — ${statusNotice}` : ''
  }`;

  const presetOptionsHaveActive =
    BUILTIN_WORKSPACE_PRESETS.some((p) => p.id === wsSnap.layout.presetId) ||
    savedPresets.some((p) => p.id === wsSnap.layout.presetId);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', padding: 10, gap: 8 }}>
      {/* Top Application Shell Bar */}
      <header
        className="vb-glass-panel"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '7px 12px',
          flexShrink: 0,
          flexWrap: 'wrap'
        }}
      >
        {/* Brand & Project Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
          <div
            style={{
              width: 30,
              height: 30,
              borderRadius: 10,
              background: 'var(--vb-accent-gradient)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--vb-on-accent-text)',
              boxShadow: '0 4px 12px var(--vb-glow)',
              flexShrink: 0
            }}
          >
            <Mic size={16} />
          </div>
          <div style={{ minWidth: 0, maxWidth: 260, marginRight: 4 }}>
            <div style={{ fontSize: 14, fontWeight: 800, letterSpacing: -0.2, whiteSpace: 'nowrap' }}>
              Vocal <span style={{ color: 'var(--vb-accent-secondary)' }}>Bitch</span>
            </div>
            <div
              title={subtitleText}
              style={{
                fontSize: 10.5,
                color: 'var(--vb-text-muted)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis'
              }}
            >
              {subtitleText}
            </div>
          </div>

          <button className="vb-btn-icon" onClick={() => void handleNewProject()} title="New Project">
            <FilePlus2 size={14} />
          </button>
          <button className="vb-btn" onClick={() => void handleOpenProject()} title="Open .vbproj folder (Ctrl+O)">
            <FolderOpen size={13} /> Open
          </button>
          <button className="vb-btn" onClick={() => void handleSaveProject(false)} title="Save Project (Ctrl+S)">
            <Save size={13} /> Save
          </button>
          <button
            className="vb-btn-icon"
            onClick={() => void handleSaveProject(true)}
            title="Save Project As... (Ctrl+Shift+S)"
          >
            <SaveAll size={14} />
          </button>

          <button
            className="vb-btn-icon"
            disabled={!projSnap.canUndo}
            onClick={() => projectStore.undo()}
            title="Undo Project Edit (Ctrl+Z)"
          >
            <Undo2 size={14} />
          </button>
          <button
            className="vb-btn-icon"
            disabled={!projSnap.canRedo}
            onClick={() => projectStore.redo()}
            title="Redo Project Edit (Ctrl+Y / Ctrl+Shift+Z)"
          >
            <Redo2 size={14} />
          </button>
        </div>

        {/* Center Command Search & Emergency Stop */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            className="vb-btn"
            onClick={() => setPaletteOpen(true)}
            style={{ minWidth: 195, justifyContent: 'flex-start', color: 'var(--vb-text-muted)' }}
          >
            <Search size={13} /> Search commands (Ctrl+K)
          </button>

          <button
            className="vb-btn vb-btn-record"
            onClick={() => void handleStopAll()}
            title="Stop Playback & Commit Any Active Recording"
          >
            <Square size={12} fill="currentColor" /> Stop All
          </button>
        </div>

        {/* Right Workspace & Theme Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <select
            aria-label="Workspace Preset"
            className="vb-select"
            value={presetOptionsHaveActive ? wsSnap.layout.presetId : 'all_in_one'}
            onChange={(e) => handlePresetSelect(e.target.value)}
            title="Workspace Preset"
          >
            <optgroup label="Built-in Layouts">
              {BUILTIN_WORKSPACE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
            {savedPresets.length > 0 && (
              <optgroup label="Saved Presets">
                {savedPresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <select
            aria-label="Theme Switcher"
            className="vb-select"
            value={wsSnap.themeId}
            onChange={(e) => workspaceStore.setTheme(e.target.value)}
            title="Live Theme Switcher"
          >
            {[...BUILTIN_THEMES, ...wsSnap.customThemes].map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>

          <button
            className="vb-btn-icon"
            disabled={!wsSnap.canUndoLayout}
            onClick={() => workspaceStore.undoLayout()}
            title="Undo Workspace Layout Change (Ctrl+Alt+Z)"
          >
            <RotateCcw size={14} />
          </button>

          <button
            className={`vb-btn ${wsSnap.layout.workspaceLocked ? 'vb-btn-primary' : ''}`}
            onClick={() => workspaceStore.toggleWorkspaceLocked()}
            title={
              wsSnap.layout.workspaceLocked
                ? 'Unlock Workspace Arrangement'
                : 'Lock Workspace Arrangement'
            }
            style={{ padding: '6px 8px' }}
          >
            {wsSnap.layout.workspaceLocked ? <Lock size={13} /> : <Unlock size={13} />}
          </button>

          <button
            className="vb-btn"
            onClick={() => workspaceStore.openOrFocusWidget('widget_library')}
            title="Open Widget Library"
          >
            <LayoutGrid size={13} /> Widgets
          </button>

          <button
            className="vb-btn vb-btn-primary"
            onClick={() => workspaceStore.openOrFocusWidget('export')}
          >
            Export
          </button>
        </div>
      </header>

      {/* Engine Disconnected Banner */}
      {!engineStatus.running && window.vbApi && (
        <div
          role="alert"
          className="vb-glass-panel"
          style={{
            padding: '6px 12px',
            borderColor: 'var(--vb-danger)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexShrink: 0,
            fontSize: 12
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--vb-danger)', fontWeight: 600 }}>
            <AlertTriangle size={14} />
            {engineStatus.message || 'Audio engine (vb-engine) is offline.'}
          </span>
          <button
            className="vb-btn"
            disabled={restartingEngine}
            onClick={() => void handleRestartEngine()}
            style={{ padding: '3px 10px', fontSize: 11.5 }}
          >
            {restartingEngine ? 'Restarting...' : 'Restart Audio Engine'}
          </button>
        </div>
      )}

      {/* Main Content: Collapsible Scrollable Sidebar + Modular Docking Workspace */}
      <div style={{ display: 'flex', flex: 1, minHeight: 0, gap: 8 }}>
        <aside
          aria-label="Studio Navigation"
          className="vb-glass-panel vb-scroll"
          style={{
            width: wsSnap.layout.sidebarCollapsed ? 52 : 156,
            flexShrink: 0,
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            transition: 'width var(--vb-transition-ms) ease'
          }}
        >
          <button
            className="vb-btn-icon"
            style={{
              alignSelf: wsSnap.layout.sidebarCollapsed ? 'center' : 'flex-end',
              flexShrink: 0
            }}
            onClick={() => workspaceStore.toggleSidebar()}
            title={wsSnap.layout.sidebarCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
          >
            {wsSnap.layout.sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>

          {navItems.map((item) => (
            <button
              key={item.label}
              className="vb-btn"
              onClick={item.action}
              title={item.label}
              style={{
                justifyContent: wsSnap.layout.sidebarCollapsed ? 'center' : 'flex-start',
                padding: wsSnap.layout.sidebarCollapsed ? '7px 0' : '6px 10px',
                flexShrink: 0,
                width: '100%',
                whiteSpace: 'nowrap'
              }}
            >
              {item.icon}
              {!wsSnap.layout.sidebarCollapsed && (
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.label}</span>
              )}
            </button>
          ))}
        </aside>

        <main style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ flex: 1, minHeight: 0 }}>
            <DockContainer
              node={wsSnap.layout.mainRoot}
              maximizedWidgetId={wsSnap.layout.maximized?.widgetId ?? null}
              isRoot
            />
          </div>
          <MinimizeShelf items={wsSnap.layout.minimized} onNotice={showNotice} />
        </main>
      </div>

      <FloatingLayer panels={wsSnap.layout.floating} />
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNewProject={() => void handleNewProject()}
        onOpenProject={() => void handleOpenProject()}
        onSaveProject={(saveAs) => void handleSaveProject(saveAs)}
        onStopAll={() => void handleStopAll()}
      />
    </div>
  );
};
