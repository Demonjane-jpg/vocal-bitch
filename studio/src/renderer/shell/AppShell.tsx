import React, { useEffect, useState } from 'react';
import {
  Activity,
  AudioWaveform,
  Bot,
  Brush,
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
import { projectStore } from '../stores/projectStore';
import { workspaceStore } from '../stores/workspaceStore';
import { telemetryStore } from '../stores/telemetryStore';
import { DockContainer } from '../workspace/DockContainer';
import { FloatingLayer } from '../workspace/FloatingLayer';
import { MinimizeShelf } from '../workspace/MinimizeShelf';
import { BUILTIN_WORKSPACE_PRESETS } from '../workspace/defaultPresets';
import { BUILTIN_THEMES } from '../theme/themes';
import { CommandPalette } from './CommandPalette';

export const AppShell: React.FC = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [wsSnap, setWsSnap] = useState(() => workspaceStore.getSnapshot());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => workspaceStore.subscribe(setWsSnap), []);

  // Keyboard shortcuts: Ctrl+K palette, Ctrl+Z/Y Project Undo, Ctrl+Alt+Z/Y Layout Undo, Esc exit maximize
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') {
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
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        workspaceStore.undoLayout();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        workspaceStore.redoLayout();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') {
        if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;
        e.preventDefault();
        projectStore.undo();
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'y') {
        if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;
        e.preventDefault();
        projectStore.redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen]);

  // Reflect recording state in WorkspaceStore so performance profiles react automatically
  useEffect(() => {
    return telemetryStore.subscribe((t) => {
      workspaceStore.setRecordingActive(t.isRecording);
    });
  }, []);

  // Periodic autosave every 60s when project already has a folder and unsaved edits
  useEffect(() => {
    const id = setInterval(async () => {
      const snap = projectStore.getSnapshot();
      if (snap.isDirty && snap.projectDir && window.vbApi) {
        try {
          const res = await window.vbApi.saveProject(snap.project, snap.projectDir, false);
          if (res) {
            projectStore.markSaved(res.projectDir, res.savedAt);
            setStatusNotice(`Autosaved at ${new Date().toLocaleTimeString()}`);
          }
        } catch {
          // ignore transient autosave failure
        }
      }
    }, 60000);
    return () => clearInterval(id);
  }, []);

  const handleOpenProject = async () => {
    if (!window.vbApi) return;
    const loaded = await window.vbApi.openProjectDialog();
    if (!loaded) return;
    // Load all project audio assets into vb-engine before syncing graph
    for (const asset of Object.values(loaded.project.assets)) {
      if (asset.absolutePath) {
        try {
          await window.vbApi.engineCall('audio.loadSource', {
            sourceId: asset.sourceId,
            filePath: asset.absolutePath
          });
        } catch {
          // Missing asset will be reported safely
        }
      }
    }
    projectStore.loadProject(loaded.project, loaded.projectDir);
    if (loaded.recoveredCrash) {
      setStatusNotice('Recovered project session from previous unexpected exit.');
    }
  };

  const handleSaveProject = async (saveAs = false) => {
    if (!window.vbApi) return;
    const res = await window.vbApi.saveProject(projSnap.project, projSnap.projectDir, saveAs);
    if (res) {
      projectStore.markSaved(res.projectDir, res.savedAt);
      setStatusNotice(`Saved to ${res.projectDir}`);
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', padding: 10, gap: 8 }}>
      {/* Top Application Shell Bar */}
      <header
        className="vb-glass-panel"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '7px 12px',
          flexShrink: 0,
          flexWrap: 'wrap'
        }}
      >
        {/* Brand & Project Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            style={{
              width: 30,
              height: 30,
              borderRadius: 10,
              background: 'var(--vb-accent-gradient)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              boxShadow: '0 4px 12px var(--vb-glow)'
            }}
          >
            <Mic size={16} />
          </div>
          <div>
            <div style={{ fontSize: 14, fontWeight: 800, letterSpacing: -0.2 }}>
              Vocal <span style={{ color: 'var(--vb-accent-secondary)' }}>Bitch</span>
            </div>
            <div style={{ fontSize: 10.5, color: 'var(--vb-text-muted)' }}>
              {projSnap.project.name}
              {projSnap.isDirty ? ' •' : ''}
              {statusNotice ? ` — ${statusNotice}` : ''}
            </div>
          </div>

          <button className="vb-btn" onClick={() => void handleOpenProject()} title="Open .vbproj folder">
            <FolderOpen size={13} /> Open
          </button>
          <button className="vb-btn" onClick={() => void handleSaveProject(false)} title="Save Project">
            <Save size={13} /> Save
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
            title="Redo Project Edit (Ctrl+Y)"
          >
            <Redo2 size={14} />
          </button>
        </div>

        {/* Center Command Search & Emergency Stop */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            className="vb-btn"
            onClick={() => setPaletteOpen(true)}
            style={{ minWidth: 210, justifyContent: 'flex-start', color: 'var(--vb-text-muted)' }}
          >
            <Search size={13} /> Search tools, themes, commands (Ctrl+K)
          </button>

          <button
            className="vb-btn vb-btn-record"
            onClick={() => void window.vbApi?.engineCall('transport.stop')}
            title="Global Emergency Stop Playback / Recording"
          >
            <Square size={12} fill="currentColor" /> Stop All
          </button>
        </div>

        {/* Right Workspace & Theme Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <select
            className="vb-select"
            value={wsSnap.layout.presetId}
            onChange={(e) => workspaceStore.loadBuiltinPreset(e.target.value)}
            title="Workspace Preset"
          >
            {BUILTIN_WORKSPACE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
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
            title="Lock/Unlock Workspace Arrangement"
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

      {/* Main Content: Collapsible Sidebar + Modular Docking Workspace */}
      <div style={{ display: 'flex', flex: 1, minHeight: 0, gap: 8 }}>
        <aside
          className="vb-glass-panel"
          style={{
            width: wsSnap.layout.sidebarCollapsed ? 52 : 156,
            flexShrink: 0,
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            transition: 'width var(--vb-transition-ms) ease'
          }}
        >
          <button
            className="vb-btn-icon"
            style={{ alignSelf: wsSnap.layout.sidebarCollapsed ? 'center' : 'flex-end' }}
            onClick={() => workspaceStore.toggleSidebar()}
            title="Toggle Sidebar"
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
                padding: wsSnap.layout.sidebarCollapsed ? '8px 0' : '7px 10px'
              }}
            >
              {item.icon}
              {!wsSnap.layout.sidebarCollapsed && <span>{item.label}</span>}
            </button>
          ))}
        </aside>

        <main style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ flex: 1, minHeight: 0 }}>
            <DockContainer
              node={wsSnap.layout.mainRoot}
              maximizedWidgetId={wsSnap.layout.maximized?.widgetId ?? null}
            />
          </div>
          <MinimizeShelf items={wsSnap.layout.minimized} />
        </main>
      </div>

      <FloatingLayer panels={wsSnap.layout.floating} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
};
