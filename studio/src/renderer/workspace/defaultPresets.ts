import type { DockNode, WorkspaceLayoutState } from '../../shared/workspaceTypes';
import { createWidgetLeaf, nextLayoutId } from './layoutModel';

export function buildAllInOneLayout(): WorkspaceLayoutState {
  const record = createWidgetLeaf('record', { id: 'w_record', complexity: 'standard' });
  const transport = createWidgetLeaf('transport', { id: 'w_transport', complexity: 'standard' });
  const lyrics = createWidgetLeaf('lyrics', { id: 'w_lyrics', complexity: 'standard' });
  const timeline = createWidgetLeaf('timeline', { id: 'w_timeline', complexity: 'standard' });
  const effects = createWidgetLeaf('effects_rack', { id: 'w_effects', complexity: 'standard' });
  const pitch = createWidgetLeaf('pitch_editor', { id: 'w_pitch', complexity: 'standard' });
  const mastering = createWidgetLeaf('mastering', { id: 'w_mastering', complexity: 'standard' });
  const takeComp = createWidgetLeaf('take_comp', { id: 'w_comp', complexity: 'standard' });
  const audioDevice = createWidgetLeaf('audio_device', { id: 'w_device', complexity: 'simple' });
  const systemMonitor = createWidgetLeaf('system_monitor', { id: 'w_sysmon', complexity: 'simple' });
  const exportW = createWidgetLeaf('export', { id: 'w_export', complexity: 'standard' });
  const mixer = createWidgetLeaf('mixer', { id: 'w_mixer', complexity: 'standard' });
  const master = createWidgetLeaf('master', { id: 'w_master', complexity: 'standard' });

  const topRow: DockNode = {
    kind: 'split',
    id: nextLayoutId('split'),
    orientation: 'horizontal',
    sizes: [0.34, 0.66],
    children: [record, transport]
  };

  const rightTabs: DockNode = {
    kind: 'tabs',
    id: nextLayoutId('tabs'),
    activeWidgetId: effects.id,
    tabs: [effects, pitch, mastering, takeComp, audioDevice, exportW, systemMonitor]
  };

  const middleRow: DockNode = {
    kind: 'split',
    id: nextLayoutId('split'),
    orientation: 'horizontal',
    sizes: [0.21, 0.50, 0.29],
    children: [lyrics, timeline, rightTabs]
  };

  const bottomRow: DockNode = {
    kind: 'split',
    id: nextLayoutId('split'),
    orientation: 'horizontal',
    sizes: [0.72, 0.28],
    children: [mixer, master]
  };

  return {
    schemaVersion: 1,
    presetId: 'all_in_one',
    presetName: 'All-in-One Studio',
    mainRoot: {
      kind: 'split',
      id: nextLayoutId('split'),
      orientation: 'vertical',
      sizes: [0.22, 0.50, 0.28],
      children: [topRow, middleRow, bottomRow]
    },
    floating: [],
    minimized: [],
    maximized: null,
    detachedWindows: [],
    editMode: false,
    workspaceLocked: false,
    autoLockDuringRecording: true,
    reflowMode: 'intelligent',
    sidebarCollapsed: false
  };
}

export function buildRecordingLayout(): WorkspaceLayoutState {
  const record = createWidgetLeaf('record', { id: 'w_rec_main', complexity: 'advanced' });
  const transport = createWidgetLeaf('transport', { id: 'w_trans_main', complexity: 'standard' });
  const timeline = createWidgetLeaf('timeline', { id: 'w_tl_rec', complexity: 'standard' });
  const device = createWidgetLeaf('audio_device', { id: 'w_dev_rec', complexity: 'standard' });

  return {
    schemaVersion: 1,
    presetId: 'recording',
    presetName: 'Recording Focus',
    mainRoot: {
      kind: 'split',
      id: nextLayoutId('split'),
      orientation: 'vertical',
      sizes: [0.34, 0.66],
      children: [
        {
          kind: 'split',
          id: nextLayoutId('split'),
          orientation: 'horizontal',
          sizes: [0.42, 0.30, 0.28],
          children: [record, transport, device]
        },
        timeline
      ]
    },
    floating: [],
    minimized: [],
    maximized: null,
    detachedWindows: [],
    editMode: false,
    workspaceLocked: false,
    autoLockDuringRecording: true,
    reflowMode: 'intelligent',
    sidebarCollapsed: true
  };
}

export function buildEditingLayout(): WorkspaceLayoutState {
  const transport = createWidgetLeaf('transport', { id: 'w_trans_ed', complexity: 'simple' });
  const timeline = createWidgetLeaf('timeline', { id: 'w_tl_ed', complexity: 'advanced' });
  const master = createWidgetLeaf('master', { id: 'w_mas_ed', complexity: 'standard' });

  return {
    schemaVersion: 1,
    presetId: 'editing',
    presetName: 'Vocal Editing',
    mainRoot: {
      kind: 'split',
      id: nextLayoutId('split'),
      orientation: 'vertical',
      sizes: [0.16, 0.84],
      children: [
        {
          kind: 'split',
          id: nextLayoutId('split'),
          orientation: 'horizontal',
          sizes: [0.7, 0.3],
          children: [transport, master]
        },
        timeline
      ]
    },
    floating: [],
    minimized: [],
    maximized: null,
    detachedWindows: [],
    editMode: false,
    workspaceLocked: false,
    autoLockDuringRecording: true,
    reflowMode: 'intelligent',
    sidebarCollapsed: true
  };
}

export function buildMixingLayout(): WorkspaceLayoutState {
  const transport = createWidgetLeaf('transport', { id: 'w_trans_mix', complexity: 'standard' });
  const timeline = createWidgetLeaf('timeline', { id: 'w_tl_mix', complexity: 'simple' });
  const mixer = createWidgetLeaf('mixer', { id: 'w_mix_main', complexity: 'advanced' });
  const master = createWidgetLeaf('master', { id: 'w_mas_mix', complexity: 'advanced' });

  return {
    schemaVersion: 1,
    presetId: 'mixing',
    presetName: 'Mixing Console',
    mainRoot: {
      kind: 'split',
      id: nextLayoutId('split'),
      orientation: 'vertical',
      sizes: [0.16, 0.36, 0.48],
      children: [
        transport,
        timeline,
        {
          kind: 'split',
          id: nextLayoutId('split'),
          orientation: 'horizontal',
          sizes: [0.76, 0.24],
          children: [mixer, master]
        }
      ]
    },
    floating: [],
    minimized: [],
    maximized: null,
    detachedWindows: [],
    editMode: false,
    workspaceLocked: false,
    autoLockDuringRecording: true,
    reflowMode: 'intelligent',
    sidebarCollapsed: false
  };
}

export function buildMinimalLayout(): WorkspaceLayoutState {
  const record = createWidgetLeaf('record', { id: 'w_rec_min', complexity: 'simple' });
  const timeline = createWidgetLeaf('timeline', { id: 'w_tl_min', complexity: 'simple' });

  return {
    schemaVersion: 1,
    presetId: 'minimal',
    presetName: 'Minimal',
    mainRoot: {
      kind: 'split',
      id: nextLayoutId('split'),
      orientation: 'vertical',
      sizes: [0.28, 0.72],
      children: [record, timeline]
    },
    floating: [],
    minimized: [],
    maximized: null,
    detachedWindows: [],
    editMode: false,
    workspaceLocked: false,
    autoLockDuringRecording: true,
    reflowMode: 'intelligent',
    sidebarCollapsed: true
  };
}

export const BUILTIN_WORKSPACE_PRESETS = [
  { id: 'all_in_one', name: 'All-in-One Studio', build: buildAllInOneLayout },
  { id: 'recording', name: 'Recording Focus', build: buildRecordingLayout },
  { id: 'editing', name: 'Vocal Editing', build: buildEditingLayout },
  { id: 'mixing', name: 'Mixing Console', build: buildMixingLayout },
  { id: 'minimal', name: 'Minimal', build: buildMinimalLayout }
];
