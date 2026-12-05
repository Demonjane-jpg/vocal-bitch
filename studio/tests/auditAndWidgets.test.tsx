// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { WIDGET_REGISTRY } from '../src/renderer/workspace/widgetRegistry';
import { WorkspaceStore, findShortcutConflicts, normalizeShortcutString } from '../src/renderer/stores/workspaceStore';
import { ProjectStore, projectStore } from '../src/renderer/stores/projectStore';
import { telemetryStore } from '../src/renderer/stores/telemetryStore';
import { BUILTIN_THEMES, computeContrastRatio, pickReadableOnAccent } from '../src/renderer/theme/themes';
import {
  collectWidgets,
  createWidgetLeaf,
  dockWidgetInTree,
  floatWidgetInWorkspace,
  minimizeWidgetInWorkspace,
  removeWidgetAnywhere,
  resizeSplitInNode,
  restoreMinimizedWidget,
  setActiveTabInNode,
  toggleInternalMaximize
} from '../src/renderer/workspace/layoutModel';
import { buildAllInOneLayout } from '../src/renderer/workspace/defaultPresets';
import { createDefaultProject } from '../src/shared/projectTypes';
import type { DockNode, WidgetComplexity, WidgetTypeId } from '../src/shared/workspaceTypes';
import type { VbDesktopApi } from '../src/shared/ipcTypes';
import { formatLyricsAsLrc } from '../src/renderer/widgets/LyricsWidget';
import { midiToNoteName } from '../src/renderer/widgets/PitchEditorWidget';
import { VocalPracticeWidget } from '../src/renderer/widgets/VocalPracticeWidget';
import { SoundSpeechWidget } from '../src/renderer/widgets/SoundSpeechWidget';
import { StemSeparatorWidget } from '../src/renderer/widgets/StemSeparatorWidget';
import {
  exportPortablePackage,
  importPortablePackage,
  validateProjectIntegrity
} from '../src/main/portablePackage';

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeCanvas2dStub(): Partial<CanvasRenderingContext2D> {
  const noop = () => undefined;
  return {
    save: noop,
    restore: noop,
    scale: noop,
    setTransform: noop,
    resetTransform: noop,
    rotate: noop,
    translate: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    rect: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    fillText: noop,
    strokeText: noop,
    setLineDash: noop,
    measureText: (t: string) => ({ width: t.length * 6 }) as TextMetrics,
    createLinearGradient: () =>
      ({
        addColorStop: noop
      }) as CanvasGradient,
    createRadialGradient: () =>
      ({
        addColorStop: noop
      }) as CanvasGradient
  };
}

function createMockVbApi(overrides: Partial<VbDesktopApi> = {}): VbDesktopApi {
  return {
    getWindowContext: vi.fn(async () => ({ windowId: 'main', mode: 'main' as const })),
    getSharedState: vi.fn(async () => ({
      project: createDefaultProject(),
      projectDir: null,
      isDirty: false,
      workspace: buildAllInOneLayout(),
      themeId: 'iridescent_glass',
      customThemes: [],
      graphicsProfile: 'balanced' as const
    })),
    broadcastStateUpdate: vi.fn(async () => undefined),
    onSharedStateUpdate: vi.fn(() => () => undefined),
    openDetachedWindow: vi.fn(async () => undefined),
    closeDetachedWindow: vi.fn(async () => undefined),
    onDetachedWindowClosed: vi.fn(() => () => undefined),
    onWindowBoundsChanged: vi.fn(() => () => undefined),
    getPathForFile: vi.fn((f: File) => `C:\\mock\\${f.name}`),
    engineCall: vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'devices.list') {
        return { inputs: [], outputs: [], asioDrivers: [], asioSdkBound: false, note: 'mock' };
      }
      if (method === 'audio.getPeaks') {
        return { peaks: [[0, 0], [-0.5, 0.5], [-0.2, 0.2]] };
      }
      if (method === 'audio.loadSource') {
        return { sourceId: params?.sourceId ?? 'src_mock', frameCount: 48000, originalSampleRate: 48000 };
      }
      if (method === 'vocal.generateWarmupWav') {
        return { outputPath: String(params?.outputPath ?? 'C:\\mock\\warmup.wav'), frameCount: 48000 * 5 };
      }
      if (method === 'record.start') {
        return { ok: true, recordStartSample: 2400, sampleRate: 48000 };
      }
      if (method === 'record.stop') {
        return { filePath: 'C:\\mock\\audio\\originals\\take1.wav', framesWritten: 96000, droppedFrames: 0 };
      }
      return { ok: true };
    }),
    getEngineStatus: vi.fn(async () => ({ running: true })),
    restartEngine: vi.fn(async () => ({ running: true })),
    onTelemetry: vi.fn(() => () => undefined),
    onEngineStatus: vi.fn(() => () => undefined),
    newProject: vi.fn(async () => ({ project: createDefaultProject(), projectDir: null })),
    openProjectDialog: vi.fn(async () => null),
    saveProject: vi.fn(async () => null),
    clearProjectLock: vi.fn(async () => undefined),
    importWavDialog: vi.fn(async () => null),
    importWavPath: vi.fn(async (filePath: string) => ({
      filePath,
      relativePath: 'audio/imports/mock.wav',
      name: 'mock.wav',
      sourceId: 'imp_1',
      frameCount: 48000,
      originalSampleRate: 48000
    })),
    prepareRecordingPath: vi.fn(async (_dir: string | null, prefix: string) => ({
      filePath: `C:\\mockproj\\audio\\originals\\${prefix}_1.wav`,
      relativePath: `audio/originals/${prefix}_1.wav`,
      sourceId: `rec_${prefix}_1`
    })),
    prepareDerivedAudioPath: vi.fn(async (_dir: string | null, sub: string, prefix: string, ext = '.wav') => {
      const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
      return {
        filePath: `C:\\mockproj\\audio\\${sub}\\${prefix}_1${cleanExt}`,
        relativePath: `audio/${sub}/${prefix}_1${cleanExt}`,
        sourceId: `drv_${prefix}_1`,
        dirPath: `C:\\mockproj\\audio\\${sub}`
      };
    }),
    exportWavDialog: vi.fn(async () => null),
    openDirectoryDialog: vi.fn(async () => null),
    deleteTempFile: vi.fn(async () => true),
    exportPortablePackageDialog: vi.fn(async () => null),
    importPortablePackageDialog: vi.fn(async () => null),
    validateProjectIntegrity: vi.fn(async () => ({
      ok: true,
      missingAssets: [],
      corruptedAssets: [],
      verifiedCount: 0
    })),
    listWorkspacePresets: vi.fn(async () => []),
    saveWorkspacePreset: vi.fn(async () => undefined),
    deleteWorkspacePreset: vi.fn(async () => undefined),
    exportWorkspaceDialog: vi.fn(async () => false),
    importWorkspaceDialog: vi.fn(async () => null),
    loadUserSettings: vi.fn(async () => null),
    saveUserSettings: vi.fn(async () => undefined),
    getAiHardwareTelemetry: vi.fn(async () => ({
      available: true,
      workerOnline: true,
      cpuPercent: 18,
      ramUsedGb: 8.2,
      ramTotalGb: 32.0,
      cudaAvailable: false,
      gpuName: null,
      vramUsedMb: null,
      vramTotalMb: null,
      gpuUtilPercent: null,
      gpuTempC: null,
      note: 'CPU fallback'
    })),
    aiRequest: vi.fn(async (method: string, apiPath: string) => {
      if (method === 'GET' && apiPath === '/models') return { models: [], storage_dir: 'C:\\mock\\models' };
      if (method === 'GET' && apiPath === '/jobs') return { jobs: [] };
      if (method === 'GET' && apiPath === '/lora') return { projects: [] };
      if (method === 'GET' && apiPath === '/producer/history') return { history: [] };
      if (method === 'GET' && apiPath === '/voice-profiles') return { profiles: [] };
      if (method === 'GET' && apiPath === '/synthetic-vocalists') return { vocalists: [] };
      return { accepted: true, ok: true };
    }),
    saveTextDialog: vi.fn(async () => null),
    savePngDialog: vi.fn(async () => null),
    ...overrides
  };
}

function validateDockTree(node: DockNode | null, seenIds: Set<string>): void {
  if (!node) return;
  if (node.kind === 'widget') {
    expect(seenIds.has(node.id)).toBe(false);
    seenIds.add(node.id);
    return;
  }
  if (node.kind === 'tabs') {
    expect(node.tabs.length).toBeGreaterThan(0);
    for (const t of node.tabs) {
      expect(seenIds.has(t.id)).toBe(false);
      seenIds.add(t.id);
    }
    expect(node.tabs.some((t) => t.id === node.activeWidgetId)).toBe(true);
    return;
  }
  expect(node.children.length).toBeGreaterThan(0);
  expect(node.sizes.length).toBe(node.children.length);
  for (const sz of node.sizes) {
    expect(Number.isFinite(sz)).toBe(true);
    expect(sz).toBeGreaterThan(0);
  }
  for (const child of node.children) {
    validateDockTree(child, seenIds);
  }
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => makeCanvas2dStub() as CanvasRenderingContext2D
  );
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  window.vbApi = createMockVbApi();
  projectStore.loadProject(createDefaultProject(), 'C:\\mockproj');
  telemetryStore.update({
    playheadSamples: 0,
    sampleRate: 48000,
    bufferSizeFrames: 256,
    isPlaying: false,
    isRecording: false,
    isLooping: false,
    loopStartSamples: 0,
    loopEndSamples: 192000,
    recordedFrames: 0,
    masterPeakL: 0,
    masterPeakR: 0,
    masterRmsL: 0,
    masterRmsR: 0,
    masterClipping: false,
    inputPeakL: 0,
    inputPeakR: 0,
    inputClipping: false,
    deviceConnected: true,
    audioCpuLoadPercent: 4.5,
    estimatedLatencyMs: 5.33,
    xrunCount: 0,
    trackMeters: [],
    liveWave: []
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('All 32 Registered Studio Widgets — Render Audit', () => {
  it('renders every registered widget (32/32) across simple, standard, and advanced modes with zero errors', async () => {
    const entries = Object.values(WIDGET_REGISTRY);
    expect(entries.length).toBe(32);

    // Seed one sample asset, clip, and take so clip-dependent widgets render rich UI paths too
    projectStore.addAssetAndClip(
      1,
      {
        sourceId: 'seed_vox_1',
        name: 'LeadVerse.wav',
        relativePath: 'audio/originals/LeadVerse.wav',
        absolutePath: 'C:\\mockproj\\audio\\originals\\LeadVerse.wav',
        sampleRate: 48000,
        originalSampleRate: 48000,
        frameCount: 48000 * 6,
        isOriginalRecording: true,
        createdAt: new Date().toISOString()
      },
      0
    );
    projectStore.addTake(1, {
      id: 'tk_seed_1',
      name: 'Take 1',
      sourceId: 'seed_vox_1',
      recordedAt: new Date().toISOString(),
      startSample: 0,
      durationSamples: 48000 * 6,
      favorite: true,
      rejected: false,
      notes: 'Clean verse'
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const modes: WidgetComplexity[] = ['simple', 'standard', 'advanced'];

    for (const meta of entries) {
      for (const complexity of modes) {
        const res = render(
          <>{meta.render({ widgetId: `test_${meta.type}_${complexity}`, complexity, linkedTrackId: null })}</>
        );
        await act(async () => {
          await Promise.resolve();
        });
        expect(res.container.firstChild).not.toBeNull();
        res.unmount();
      }
    }

    expect(errSpy).not.toHaveBeenCalled();
  });
});

describe('WCAG 2.1 AA Theme Contrast Audit (All 11 Built-In Themes)', () => {
  it('guarantees >= 4.5:1 contrast for text tokens, dropdown options, and button labels across every theme & gradient stop', () => {
    expect(BUILTIN_THEMES.length).toBe(11);
    const failures: string[] = [];

    for (const theme of BUILTIN_THEMES) {
      const bgStops = theme.appBgGradient.match(/#[0-9a-fA-F]{6}\b/g) ?? [
        theme.isDark ? '#14141A' : '#F2F2F8'
      ];
      for (const stop of bgStops) {
        for (const [label, fg] of [
          ['textPrimary', theme.textPrimary],
          ['textSecondary', theme.textSecondary],
          ['textMuted', theme.textMuted]
        ] as const) {
          const ratio = computeContrastRatio(fg, theme.surfaceBg, stop);
          if (ratio === null || ratio < 4.5) {
            failures.push(`${theme.id}: ${label} (${fg}) over surfaceBg (${theme.surfaceBg}) on ${stop} = ${ratio}:1`);
          }
        }
      }

      const onAccent = theme.onAccentText || pickReadableOnAccent(theme.accentPrimary);
      const primaryRatio = computeContrastRatio(onAccent, theme.accentPrimary);
      if (primaryRatio === null || primaryRatio < 4.5) {
        failures.push(`${theme.id}: onAccentText (${onAccent}) on accentPrimary (${theme.accentPrimary}) = ${primaryRatio}:1`);
      }

      const accentStops = theme.accentGradient.match(/#[0-9a-fA-F]{6}\b/g) ?? [];
      for (const aStop of accentStops) {
        const stopRatio = computeContrastRatio(onAccent, aStop);
        if (stopRatio === null || stopRatio < 4.5) {
          failures.push(`${theme.id}: onAccentText (${onAccent}) on accentGradient stop (${aStop}) = ${stopRatio}:1`);
        }
      }

      if (theme.optionBg) {
        const optRatio = computeContrastRatio(theme.textPrimary, theme.optionBg);
        if (optRatio === null || optRatio < 4.5) {
          failures.push(`${theme.id}: textPrimary (${theme.textPrimary}) on optionBg (${theme.optionBg}) = ${optRatio}:1`);
        }
      }
    }

    expect(failures).toEqual([]);
  });
});

describe('WorkspaceStore — openOrFocusWidget, Shortcuts & 500-op Layout Stress', () => {
  it('activates inactive tabs, raises floating panels, restores minimized, unmaximizes via snapshotMainRoot, and focuses detached windows without duplicating', () => {
    const ws = new WorkspaceStore(buildAllInOneLayout());
    const openDetachedSpy = window.vbApi!.openDetachedWindow as ReturnType<typeof vi.fn>;

    // 1. Inactive tab activation
    const countAll = (type: WidgetTypeId) => {
      const l = ws.getSnapshot().layout;
      return (
        collectWidgets(l.mainRoot).filter((w) => w.widgetType === type).length +
        l.floating.filter((f) => f.widget.widgetType === type).length +
        l.minimized.filter((m) => m.widget.widgetType === type).length +
        l.detachedWindows.reduce(
          (acc, d) => acc + collectWidgets(d.root).filter((w) => w.widgetType === type).length,
          0
        )
      );
    };

    const lyricsId = ws.openOrFocusWidget('lyrics');
    const mixerId = ws.openOrFocusWidget('mixer');
    ws.dockWidget(lyricsId, mixerId, 'center');
    // Now mixer and lyrics share a tab group; activate mixer then focus lyrics
    const findGroup = (n: DockNode | null, id: string): string | null => {
      if (!n) return null;
      if (n.kind === 'tabs' && n.tabs.some((t) => t.id === id)) return n.id;
      if (n.kind === 'split') {
        for (const c of n.children) {
          const hit = findGroup(c, id);
          if (hit) return hit;
        }
      }
      return null;
    };
    const gid = findGroup(ws.getSnapshot().layout.mainRoot, lyricsId)!;
    ws.selectTab(gid, mixerId);
    ws.openOrFocusWidget('lyrics');
    const checkActive = (n: DockNode | null): string | null => {
      if (!n) return null;
      if (n.kind === 'tabs' && n.id === gid) return n.activeWidgetId;
      if (n.kind === 'split') {
        for (const c of n.children) {
          const hit = checkActive(c);
          if (hit) return hit;
        }
      }
      return null;
    };
    expect(checkActive(ws.getSnapshot().layout.mainRoot)).toBe(lyricsId);
    expect(countAll('lyrics')).toBe(1);

    // 2. Floating panel bringToFront
    const masterId = ws.openOrFocusWidget('master');
    ws.floatWidget(lyricsId);
    ws.floatWidget(masterId);
    const zBefore = ws.getSnapshot().layout.floating.find((f) => f.widget.id === lyricsId)!.zIndex;
    const zOther = ws.getSnapshot().layout.floating.find((f) => f.widget.id === masterId)!.zIndex;
    expect(zBefore).toBeLessThan(zOther);
    ws.openOrFocusWidget('lyrics');
    const zAfter = ws.getSnapshot().layout.floating.find((f) => f.widget.id === lyricsId)!.zIndex;
    expect(zAfter).toBeGreaterThan(zOther);

    // 3. Minimized widget restore
    ws.minimizeWidget(lyricsId);
    expect(ws.getSnapshot().layout.minimized.some((m) => m.widget.id === lyricsId)).toBe(true);
    ws.openOrFocusWidget('lyrics');
    expect(ws.getSnapshot().layout.minimized.some((m) => m.widget.id === lyricsId)).toBe(false);
    expect(countAll('lyrics')).toBe(1);

    // 4. Maximized widget -> focusing hidden docked widget in snapshotMainRoot restores without duplicating
    const timelineId = ws.openOrFocusWidget('timeline');
    const recordId = ws.openOrFocusWidget('record');
    ws.toggleMaximize(timelineId);
    expect(ws.getSnapshot().layout.maximized?.widgetId).toBe(timelineId);
    const focusedRec = ws.openOrFocusWidget('record');
    expect(focusedRec).toBe(recordId);
    expect(ws.getSnapshot().layout.maximized).toBeNull();
    expect(countAll('record')).toBe(1);

    // 5. Detached window focus (calls openDetachedWindow instead of spawning a duplicate)
    const detLeaf = createWidgetLeaf('theme_creator');
    const curLayout = ws.getSnapshot().layout;
    ws.applyRemoteState(
      {
        ...curLayout,
        detachedWindows: [
          {
            windowId: 'det_theme_creator',
            title: 'Theme Creator',
            mode: 'popout',
            root: detLeaf,
            bounds: { x: 100, y: 100, width: 600, height: 500 }
          }
        ]
      },
      ws.getSnapshot().themeId,
      ws.getSnapshot().graphicsProfile
    );
    const detHit = ws.openOrFocusWidget('theme_creator');
    expect(detHit).toBe(detLeaf.id);
    expect(openDetachedSpy).toHaveBeenCalled();
    expect(countAll('theme_creator')).toBe(1);

    // 6. Multi-instance creation
    const extraTimeline = ws.openNewWidgetInstance('timeline');
    expect(extraTimeline).not.toBe(timelineId);
    expect(countAll('timeline')).toBe(2);
  });

  it('normalizes shortcuts and detects modifier-order / whitespace conflicts', () => {
    expect(normalizeShortcutString('alt + ctrl + z')).toBe('Ctrl+Alt+Z');
    expect(normalizeShortcutString('cmd + shift + s')).toBe('Ctrl+Shift+S');
    const conflicts = findShortcutConflicts([
      { id: 'a', label: 'Action A', keys: 'Ctrl + Alt + Z' },
      { id: 'b', label: 'Action B', keys: 'Alt+Ctrl+z' }
    ]);
    expect(conflicts.length).toBe(1);
    expect(conflicts[0]).toContain('Action A & Action B');
  });

  it('survives 500 deterministic random layout operations with zero tree invariant violations', () => {
    const rng = makeSeededRng(0x51a7001);
    const types = Object.keys(WIDGET_REGISTRY) as WidgetTypeId[];
    const zones = ['left', 'right', 'top', 'bottom', 'center', 'edge-left', 'edge-right', 'edge-top', 'edge-bottom'] as const;
    let state = buildAllInOneLayout();

    for (let i = 0; i < 500; i++) {
      const docked = collectWidgets(state.mainRoot);
      const op = Math.floor(rng() * 8);

      if (op === 0 && docked.length < 18) {
        const wt = types[Math.floor(rng() * types.length)];
        const leaf = createWidgetLeaf(wt);
        const target = docked.length > 0 ? docked[Math.floor(rng() * docked.length)].id : null;
        const zone = zones[Math.floor(rng() * zones.length)];
        state = { ...state, mainRoot: dockWidgetInTree(state.mainRoot, leaf, target, zone) };
      } else if (op === 1 && docked.length > 1) {
        const w = docked[Math.floor(rng() * docked.length)];
        const target = docked[Math.floor(rng() * docked.length)];
        if (w.id !== target.id) {
          const cleaned = removeWidgetAnywhere(state, w.id);
          if (cleaned.removed) {
            const zone = zones[Math.floor(rng() * zones.length)];
            state = {
              ...cleaned.state,
              mainRoot: dockWidgetInTree(cleaned.state.mainRoot, cleaned.removed, target.id, zone)
            };
          }
        }
      } else if (op === 2 && docked.length > 0) {
        const w = docked[Math.floor(rng() * docked.length)];
        state = floatWidgetInWorkspace(state, w.id);
      } else if (op === 3 && docked.length > 0) {
        const w = docked[Math.floor(rng() * docked.length)];
        state = minimizeWidgetInWorkspace(state, w.id);
      } else if (op === 4 && state.minimized.length > 0) {
        const m = state.minimized[Math.floor(rng() * state.minimized.length)];
        state = restoreMinimizedWidget(state, m.widget.id);
      } else if (op === 5 && docked.length > 0) {
        const w = docked[Math.floor(rng() * docked.length)];
        state = toggleInternalMaximize(state, w.id);
      } else if (op === 6 && state.mainRoot && state.mainRoot.kind === 'split') {
        const div = Math.floor(rng() * Math.max(1, state.mainRoot.children.length - 1));
        state = {
          ...state,
          mainRoot: resizeSplitInNode(state.mainRoot, state.mainRoot.id, div, (rng() - 0.5) * 0.4)
        };
      } else if (op === 7 && state.mainRoot) {
        const findTab = (n: DockNode): { id: string; tabs: string[] } | null => {
          if (n.kind === 'tabs') return { id: n.id, tabs: n.tabs.map((t) => t.id) };
          if (n.kind === 'split') {
            for (const c of n.children) {
              const hit = findTab(c);
              if (hit) return hit;
            }
          }
          return null;
        };
        const tg = findTab(state.mainRoot);
        if (tg) {
          const pick = tg.tabs[Math.floor(rng() * tg.tabs.length)];
          state = { ...state, mainRoot: setActiveTabInNode(state.mainRoot, tg.id, pick) };
        }
      }

      const seen = new Set<string>();
      validateDockTree(state.mainRoot, seen);
      for (const f of state.floating) {
        expect(seen.has(f.widget.id)).toBe(false);
        seen.add(f.widget.id);
      }
      for (const m of state.minimized) {
        expect(seen.has(m.widget.id)).toBe(false);
        seen.add(m.widget.id);
      }
    }
  });
});

describe('ProjectStore — 500-op Stress, Comp Crossfades & Recording Commit', () => {
  it('survives 500 deterministic random project/clip/undo/redo mutations cleanly', () => {
    const rng = makeSeededRng(0x900df00d);
    const store = new ProjectStore(createDefaultProject());

    for (let i = 0; i < 500; i++) {
      const snap = store.getSnapshot();
      const tracks = snap.project.tracks;
      const op = Math.floor(rng() * 9);

      if (op === 0 && tracks.length < 16) {
        store.addTrack(`T_${i}`, i % 3 === 0 ? 'instrumental' : 'backing_vocal');
      } else if (op === 1 && tracks.length > 1) {
        store.removeTrack(tracks[Math.floor(rng() * tracks.length)].id);
      } else if (op === 2 && tracks.length > 0) {
        const tr = tracks[Math.floor(rng() * tracks.length)];
        const sid = `src_${i}`;
        store.addAssetAndClip(
          tr.id,
          {
            sourceId: sid,
            name: `clip_${i}.wav`,
            relativePath: `audio/imports/clip_${i}.wav`,
            absolutePath: `C:\\mock\\clip_${i}.wav`,
            sampleRate: 48000,
            originalSampleRate: 48000,
            frameCount: 48000 * 4,
            isOriginalRecording: false,
            createdAt: new Date().toISOString()
          },
          Math.floor(rng() * 48000 * 10)
        );
      } else if (op === 3 && tracks.length > 0) {
        const tr = tracks[Math.floor(rng() * tracks.length)];
        if (tr.clips.length > 0) {
          const cl = tr.clips[Math.floor(rng() * tr.clips.length)];
          const splitAt = cl.timelineStartSamples + Math.floor(cl.durationSamples * (0.2 + rng() * 0.6));
          store.splitClipAtSample(tr.id, cl.id, splitAt);
        }
      } else if (op === 4 && tracks.length > 0) {
        const tr = tracks[Math.floor(rng() * tracks.length)];
        if (tr.clips.length > 0) {
          const cl = tr.clips[Math.floor(rng() * tr.clips.length)];
          store.duplicateClip(tr.id, cl.id);
        }
      } else if (op === 5 && tracks.length > 1) {
        const from = tracks[Math.floor(rng() * tracks.length)];
        const to = tracks[Math.floor(rng() * tracks.length)];
        if (from.clips.length > 0) {
          const cl = from.clips[Math.floor(rng() * from.clips.length)];
          store.moveClip(from.id, to.id, cl.id, Math.floor(rng() * 48000 * 8));
        }
      } else if (op === 6 && tracks.length > 0) {
        const tr = tracks[Math.floor(rng() * tracks.length)];
        if (tr.clips.length > 0) {
          const cl = tr.clips[Math.floor(rng() * tr.clips.length)];
          store.deleteClip(tr.id, cl.id);
        }
      } else if (op === 7) {
        store.undo();
      } else if (op === 8) {
        store.redo();
      }

      const after = store.getSnapshot().project;
      const trackIds = new Set<number>();
      const clipIds = new Set<number>();
      for (const t of after.tracks) {
        expect(trackIds.has(t.id)).toBe(false);
        trackIds.add(t.id);
        for (const c of t.clips) {
          expect(clipIds.has(c.id)).toBe(false);
          clipIds.add(c.id);
          expect(c.timelineStartSamples).toBeGreaterThanOrEqual(0);
          expect(c.sourceOffsetSamples).toBeGreaterThanOrEqual(0);
          expect(c.durationSamples).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it('builds truly overlapping equal-power crossfaded comp clips with zero silent dip at boundary', () => {
    const store = new ProjectStore(createDefaultProject());
    store.addTake(1, {
      id: 'tk_1',
      name: 'Take 1',
      sourceId: 's1',
      recordedAt: new Date().toISOString(),
      startSample: 0,
      durationSamples: 96000,
      favorite: false,
      rejected: false,
      notes: ''
    });
    store.addTake(1, {
      id: 'tk_2',
      name: 'Take 2',
      sourceId: 's2',
      recordedAt: new Date().toISOString(),
      startSample: 0,
      durationSamples: 96000,
      favorite: false,
      rejected: false,
      notes: ''
    });

    store.applyCompToTrack(1, [
      { id: 'seg_a', takeId: 'tk_1', startSample: 0, endSample: 48000, crossfadeMs: 50 },
      { id: 'seg_b', takeId: 'tk_2', startSample: 48000, endSample: 96000, crossfadeMs: 50 }
    ]);

    const clips = store.getSnapshot().project.tracks[0].clips;
    expect(clips.length).toBe(2);
    const clipAEnd = clips[0].timelineStartSamples + clips[0].durationSamples;
    const clipBStart = clips[1].timelineStartSamples;
    // 50 ms at 48 kHz = 2400 samples overlap!
    expect(clipAEnd).toBeGreaterThan(48000);
    expect(clipBStart).toBeLessThan(48000);
    expect(clipAEnd - clipBStart).toBe(2400);
    expect(clips[0].fadeOutSamples).toBe(2400);
    expect(clips[1].fadeInSamples).toBe(2400);
    expect(clips[0].fadeCurve).toBe('equal_power');
  });

  it('deduplicates concurrent stopAndCommitRecording calls and commits take+clip in 1 atomic undo step', async () => {
    const store = new ProjectStore(createDefaultProject());
    store.setActiveRecording({
      trackId: 1,
      sourceId: 'rec_atomic_1',
      filePath: 'C:\\mock\\audio\\originals\\take1.wav',
      relativePath: 'audio/originals/take1.wav',
      startSample: 2400,
      sampleRate: 48000,
      takeName: 'Take 1'
    });

    const [r1, r2] = await Promise.all([
      store.stopAndCommitRecording(),
      store.stopAndCommitRecording()
    ]);
    expect(r1.committed).toBe(true);
    expect(r2.committed).toBe(true);

    const t1 = store.getSnapshot().project.tracks[0];
    expect(t1.clips.length).toBe(1);
    expect(t1.takes.length).toBe(1);
    expect(t1.clips[0].timelineStartSamples).toBe(2400);

    // Single undo removes BOTH clip and take cleanly
    store.undo();
    const afterUndo = store.getSnapshot().project.tracks[0];
    expect(afterUndo.clips.length).toBe(0);
    expect(afterUndo.takes.length).toBe(0);
  });
});

describe('Portable Package Security & Tamper Verification', () => {
  const tmpDirs: string[] = [];
  afterEach(() => {
    for (const d of tmpDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('detects project.json tampering, audio SHA-256 mismatch, path traversal, and directory overlap', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vb_pkg_audit_'));
    tmpDirs.push(root);
    const srcProjDir = path.join(root, 'src.vbproj');
    const pkgDir = path.join(root, 'out.vbpkg');
    const dstProjDir = path.join(root, 'dst.vbproj');

    fs.mkdirSync(path.join(srcProjDir, 'audio', 'originals'), { recursive: true });
    const wavAbs = path.join(srcProjDir, 'audio', 'originals', 'lead.wav');
    fs.writeFileSync(wavAbs, Buffer.from('RIFF_FAKE_HEADER_BYTES_FOR_HASH_CHECK'));

    const proj = createDefaultProject('TamperTest');
    proj.assets['s1'] = {
      sourceId: 's1',
      name: 'lead.wav',
      relativePath: 'audio/originals/lead.wav',
      absolutePath: wavAbs,
      sampleRate: 48000,
      originalSampleRate: 48000,
      frameCount: 100,
      isOriginalRecording: true,
      createdAt: new Date().toISOString()
    };

    const exported = exportPortablePackage(proj, srcProjDir, pkgDir);
    expect(exported.assetCount).toBe(1);

    // Overlap rejection
    expect(() => exportPortablePackage(proj, srcProjDir, path.join(srcProjDir, 'nested.vbpkg'))).toThrow();

    // Clean import passes integrity
    const clean = importPortablePackage(pkgDir, dstProjDir);
    expect(clean.integrity.ok).toBe(true);
    expect(clean.integrity.verifiedCount).toBe(1);

    // Audio tamper detection (exported relative path is audio/originals/s1_lead.wav)
    fs.writeFileSync(path.join(dstProjDir, 'audio', 'originals', 's1_lead.wav'), Buffer.from('CORRUPTED_BYTES'));
    const report = validateProjectIntegrity(dstProjDir);
    expect(report.ok).toBe(false);
    expect(report.corruptedAssets).toContain('audio/originals/s1_lead.wav');

    // project.json tamper detection on package import
    const tamperedPkg = path.join(root, 'tampered.vbpkg');
    fs.cpSync(pkgDir, tamperedPkg, { recursive: true });
    const projJsonPath = path.join(tamperedPkg, 'project.json');
    const edited = JSON.parse(fs.readFileSync(projJsonPath, 'utf8'));
    edited.name = 'HIJACKED';
    fs.writeFileSync(projJsonPath, JSON.stringify(edited));
    expect(() => importPortablePackage(tamperedPkg, path.join(root, 'dst_tampered.vbproj'))).toThrow();

    // Path traversal rejection in manifest
    const travPkg = path.join(root, 'trav.vbpkg');
    fs.cpSync(pkgDir, travPkg, { recursive: true });
    const manPath = path.join(travPkg, 'package_manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manPath, 'utf8'));
    manifest.files['../escape.wav'] = '0'.repeat(64);
    fs.writeFileSync(manPath, JSON.stringify(manifest));
    expect(() => importPortablePackage(travPkg, path.join(root, 'dst_trav.vbproj'))).toThrow();
  });
});

describe('Targeted Regression Tests for Critical Fixed Bugs', () => {
  it('formats LRC centisecond boundaries without [00:60.00] rollover or negative timestamps', () => {
    const out = formatLyricsAsLrc(
      [
        {
          id: 's1',
          type: 'verse',
          title: 'Verse 1',
          lines: [
            { id: 'l1', text: 'Rollover check', timestampSec: 59.996 },
            { id: 'l2', text: 'Negative check', timestampSec: -5 },
            { id: 'l3', text: 'Invalid timestamp line', timestampSec: Number.NaN }
          ]
        }
      ],
      'Test Song'
    );
    expect(out).toContain('[01:00.00]Rollover check');
    expect(out).toContain('[00:00.00]Negative check');
    expect(out).toContain('\nInvalid timestamp line');
    expect(out).not.toContain('60.00');
    expect(out).not.toContain('NaN');
  });

  it('guards midiToNoteName against non-finite numbers and preserves A4 = 69', () => {
    expect(midiToNoteName(69)).toBe('A4');
    expect(midiToNoteName(60)).toBe('C4');
    expect(midiToNoteName(Number.NaN)).toBe('—');
    expect(midiToNoteName(Infinity)).toBe('—');
  });

  it('VocalPracticeWidget adds warm-up guide as audible instrumental (NOT muted reference) in audio/renders/', async () => {
    const { getByText } = render(<VocalPracticeWidget widgetId="vp1" complexity="standard" />);
    fireEvent.click(getByText('Generate Warm-Up Guide Track'));
    await waitFor(() => {
      const tracks = projectStore.getSnapshot().project.tracks;
      expect(tracks.some((t) => t.name.includes('Warm-Up'))).toBe(true);
    });
    const warmupTrack = projectStore.getSnapshot().project.tracks.find((t) => t.name.includes('Warm-Up'))!;
    expect(warmupTrack.role).toBe('instrumental');
    expect(warmupTrack.isReference).toBe(false);
    expect(warmupTrack.armed).toBe(false);
    const asset = projectStore.getSnapshot().project.assets[warmupTrack.clips[0].sourceId];
    expect(asset.relativePath).toMatch(/^audio\/renders\//);
  });

  it('SoundSpeechWidget stores portable relativePath (not absolutePath) in audio/renders/ with 1 undo step', async () => {
    window.vbApi = createMockVbApi({
      aiRequest: vi.fn(async () => ({
        accepted: true,
        output_path: 'C:\\mockproj\\audio\\renders\\sfx_drum_loop_1.wav',
        duration_sec: 4.0
      }))
    });
    const beforeCount = projectStore.getSnapshot().project.tracks.length;
    const { getByText } = render(<SoundSpeechWidget widgetId="ss1" complexity="standard" />);
    fireEvent.click(getByText('Generate WAV & Add Track'));
    await waitFor(() => {
      expect(projectStore.getSnapshot().project.tracks.length).toBe(beforeCount + 1);
    });
    const added = projectStore.getSnapshot().project.tracks[beforeCount];
    const asset = projectStore.getSnapshot().project.assets[added.clips[0].sourceId];
    expect(asset.relativePath).toBe('audio/renders/sfx_drum_loop_1.wav');
    expect(path.isAbsolute(asset.relativePath)).toBe(false);

    // Single undo removes track + clip atomically
    await act(async () => {
      projectStore.undo();
    });
    expect(projectStore.getSnapshot().project.tracks.length).toBe(beforeCount);
  });

  it('StemSeparatorWidget creates relative POSIX stem paths, disarms vocals stem, and mutes original clip in 1 undo step', async () => {
    projectStore.addAssetAndClip(
      1,
      {
        sourceId: 'song_1',
        name: 'FullSong.wav',
        relativePath: 'audio/imports/FullSong.wav',
        absolutePath: 'C:\\mockproj\\audio\\imports\\FullSong.wav',
        sampleRate: 48000,
        originalSampleRate: 48000,
        frameCount: 48000 * 4,
        isOriginalRecording: false,
        createdAt: new Date().toISOString()
      },
      0
    );
    window.vbApi = createMockVbApi({
      aiRequest: vi.fn(async (_m: string, _p: string, body?: unknown) => {
        const outDir = (body as { output_dir: string }).output_dir;
        return {
          accepted: true,
          status: 'completed',
          stems: {
            vocals: `${outDir}\\vocals.wav`,
            drums: `${outDir}\\drums.wav`,
            bass: `${outDir}\\bass.wav`,
            other: `${outDir}\\other.wav`
          }
        };
      })
    });

    const beforeCount = projectStore.getSnapshot().project.tracks.length;
    const { getByText } = render(<StemSeparatorWidget widgetId="st1" complexity="standard" />);
    fireEvent.click(getByText('Separate into 4 Tracks'));
    await waitFor(() => {
      expect(projectStore.getSnapshot().project.tracks.length).toBe(beforeCount + 4);
    });

    const snap = projectStore.getSnapshot();
    const origClip = snap.project.tracks[0].clips[0];
    expect(origClip.muted).toBe(true);

    const vocalStemTrack = snap.project.tracks.find((t) => t.name.includes('[vocals]'))!;
    expect(vocalStemTrack.armed).toBe(false);
    const vocalAsset = snap.project.assets[vocalStemTrack.clips[0].sourceId];
    expect(vocalAsset.relativePath).toMatch(/^audio\/stems\/stems_[^/]+\/vocals\.wav$/);
    expect(vocalAsset.relativePath).not.toContain('C:');

    // Single undo removes all 4 stem tracks AND unmutes original clip
    await act(async () => {
      projectStore.undo();
    });
    expect(projectStore.getSnapshot().project.tracks.length).toBe(beforeCount);
    expect(projectStore.getSnapshot().project.tracks[0].clips[0].muted).toBe(false);
  });
});
