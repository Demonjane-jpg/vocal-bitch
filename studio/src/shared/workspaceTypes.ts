export type WidgetComplexity = 'simple' | 'standard' | 'advanced';

export type WidgetTypeId =
  | 'record'
  | 'transport'
  | 'timeline'
  | 'mixer'
  | 'master'
  | 'mastering'
  | 'effects_rack'
  | 'stem_separator'
  | 'song_analyzer'
  | 'ai_remix_studio'
  | 'take_comp'
  | 'lyrics'
  | 'pitch_editor'
  | 'harmony_doubler'
  | 'theme_creator'
  | 'shortcuts_guide'
  | 'voice_profiles'
  | 'ai_generate'
  | 'ai_producer'
  | 'lora_studio'
  | 'vocal_practice'
  | 'project_templates'
  | 'midi_studio'
  | 'sound_speech_studio'
  | 'lyric_visuals'
  | 'live_performance'
  | 'model_manager'
  | 'audio_device'
  | 'export'
  | 'widget_library'
  | 'workspace_settings'
  | 'system_monitor';

export interface WidgetStyleOverride {
  accentColor?: string;
  surfaceBg?: string;
  opacity?: number;
  borderRadius?: number;
}

export interface WidgetLeafNode {
  kind: 'widget';
  id: string;
  widgetType: WidgetTypeId;
  title?: string;
  complexity: WidgetComplexity;
  pinned: boolean;
  locked: boolean;
  linkedTrackId?: number | null;
  styleOverride?: WidgetStyleOverride;
}

export interface TabGroupNode {
  kind: 'tabs';
  id: string;
  activeWidgetId: string;
  tabs: WidgetLeafNode[];
}

export interface SplitNode {
  kind: 'split';
  id: string;
  orientation: 'horizontal' | 'vertical';
  sizes: number[]; // normalized fractions summing to 1.0
  children: DockNode[];
}

export type DockNode = SplitNode | TabGroupNode | WidgetLeafNode;

export type DockDropZone =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'center'
  | 'edge-left'
  | 'edge-right'
  | 'edge-top'
  | 'edge-bottom';

export interface FloatingPanelState {
  widget: WidgetLeafNode;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
}

export interface MinimizedWidgetState {
  widget: WidgetLeafNode;
  previousTargetId?: string;
}

export interface DetachedWindowState {
  windowId: string;
  mode: 'popout' | 'workspace';
  root: DockNode;
  bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  displayId?: number;
  title?: string;
}

export type GraphicsPerfProfile =
  | 'max_quality'
  | 'balanced'
  | 'low_resource'
  | 'recording_performance';

export type ReflowMode = 'intelligent' | 'preserve_proportions' | 'manual';

export interface WorkspaceLayoutState {
  schemaVersion: number;
  presetId: string;
  presetName: string;
  mainRoot: DockNode | null;
  floating: FloatingPanelState[];
  minimized: MinimizedWidgetState[];
  maximized: {
    widgetId: string;
    snapshotMainRoot: DockNode | null;
  } | null;
  detachedWindows: DetachedWindowState[];
  editMode: boolean;
  workspaceLocked: boolean;
  autoLockDuringRecording: boolean;
  reflowMode: ReflowMode;
  sidebarCollapsed: boolean;
}

export interface BackgroundCustomization {
  mode: 'theme' | 'solid' | 'gradient';
  customColor: string;
  customGradient: string;
  overlayOpacity: number;
}

export interface WorkspacePresetFile {
  schemaVersion: number;
  id: string;
  name: string;
  savedAt: string;
  layout?: WorkspaceLayoutState;
  themeId?: string;
  customThemes?: import('./themeTypes').ThemeTokens[];
  graphicsProfile?: GraphicsPerfProfile;
  background?: BackgroundCustomization;
}

export interface ShortcutBinding {
  id: string;
  label: string;
  keys: string;
}

export type PartialRestoreMode = 'replace_all' | 'layout_only' | 'theme_only' | 'add_missing_widgets';
