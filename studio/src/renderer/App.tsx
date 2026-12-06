import React, { useEffect, useState } from 'react';
import type { ProjectData } from '../shared/projectTypes';
import type { EngineStatusPayload } from '../shared/ipcTypes';
import { AppShell } from './shell/AppShell';
import { projectStore } from './stores/projectStore';
import { telemetryStore } from './stores/telemetryStore';
import { workspaceStore } from './stores/workspaceStore';
import { DockContainer } from './workspace/DockContainer';
import { WidgetFrame } from './workspace/WidgetFrame';
import { findWidgetInNode } from './workspace/layoutModel';

export function toEngineGraphPayload(p: ProjectData) {
  return {
    sampleRate: p.sampleRate,
    tempoBpm: p.tempoBpm,
    metronomeEnabled: p.metronomeEnabled,
    metronomeVolumeDb: p.metronomeVolumeDb,
    loopEnabled: p.loopEnabled,
    loopStartSamples: p.loopStartSamples,
    loopEndSamples: p.loopEndSamples,
    masterVolumeDb: p.masterVolumeDb,
    referenceAuditionActive: p.referenceAuditionActive,
    mastering: p.mastering,
    tracks: p.tracks.map((t) => ({
      id: t.id,
      name: t.name,
      volumeDb: t.volumeDb,
      pan: t.pan,
      mute: t.mute,
      solo: t.solo,
      armed: t.armed,
      monitorInput: t.monitorInput,
      monitorProcessed: Boolean(t.monitorProcessed),
      isReference: t.isReference,
      inputGainDb: t.inputGainDb,
      sendReverb: t.sendReverb,
      sendDelay: t.sendDelay,
      effects: t.effects,
      automation: t.automation,
      clips: t.clips.map((c) => ({
        id: c.id,
        sourceId: c.sourceId,
        sourceOffsetSamples: c.sourceOffsetSamples,
        timelineStartSamples: c.timelineStartSamples,
        durationSamples: c.durationSamples,
        gainDb: c.gainDb,
        fadeInSamples: c.fadeInSamples,
        fadeOutSamples: c.fadeOutSamples,
        fadeCurve: c.fadeCurve,
        muted: c.muted
      }))
    }))
  };
}

interface WindowCtx {
  windowId: string;
  mode: 'main' | 'popout' | 'workspace';
  widgetId?: string;
}

function parseInitialWindowContext(): WindowCtx {
  if (typeof window === 'undefined') return { windowId: 'main', mode: 'main' };
  try {
    const sp = new URLSearchParams(window.location.search);
    const modeParam = sp.get('mode');
    const mode: WindowCtx['mode'] =
      modeParam === 'popout' ? 'popout' : modeParam === 'workspace' ? 'workspace' : 'main';
    const windowId = sp.get('windowId') || 'main';
    const widgetId = sp.get('widgetId') || undefined;
    return { windowId, mode, widgetId };
  } catch {
    return { windowId: 'main', mode: 'main' };
  }
}

export const App: React.FC = () => {
  const [windowCtx, setWindowCtx] = useState<WindowCtx>(parseInitialWindowContext);
  const [wsSnap, setWsSnap] = useState(() => workspaceStore.getSnapshot());
  const [engineStatus, setEngineStatus] = useState<EngineStatusPayload>({ running: true });

  useEffect(() => workspaceStore.subscribe(setWsSnap), []);

  useEffect(() => {
    const initialCtx = parseInitialWindowContext();
    workspaceStore.syncDomTheme();

    // Wire ProjectStore -> vb-engine sync & multi-window broadcast
    projectStore.setCallbacks(
      (proj) => {
        window.vbApi?.engineCall('project.syncGraph', toEngineGraphPayload(proj)).catch(() => {
          // Engine offline errors are surfaced via engineStatus banner
        });
      },
      (project, projectDir, isDirty) => {
        window.vbApi?.broadcastStateUpdate({ project, projectDir, isDirty }).catch(() => undefined);
      }
    );

    workspaceStore.setBroadcastHandler(
      (workspace, themeId, graphicsProfile, customThemes, background, shortcuts) => {
        window.vbApi
          ?.broadcastStateUpdate({
            workspace,
            themeId,
            graphicsProfile,
            customThemes,
            background,
            shortcuts
          })
          .catch(() => undefined);
      }
    );

    if (initialCtx.mode === 'main') {
      workspaceStore.setPersistHandler(
        (settings) => {
          window.vbApi?.saveUserSettings?.(settings).catch(() => undefined);
        },
        (windowId) => {
          window.vbApi?.closeDetachedWindow(windowId).catch(() => undefined);
        }
      );
    }

    if (!window.vbApi) return;

    let cancelled = false;

    window.vbApi
      .getWindowContext()
      .then((ctx) => {
        if (!cancelled && ctx) setWindowCtx(ctx);
      })
      .catch(() => undefined);

    window.vbApi
      .getEngineStatus?.()
      .then((st) => {
        if (!cancelled && st) setEngineStatus(st);
      })
      .catch(() => undefined);

    // Hydrate state BEFORE syncing graph, and ONLY run initial sync from main window
    // (prevents newly opened popout windows from overwriting live audio engine graph!)
    window.vbApi
      .getSharedState()
      .then((shared) => {
        if (cancelled) return;
        if (shared?.project) {
          projectStore.applyRemoteState(shared.project, shared.projectDir, shared.isDirty);
        }
        if (shared?.workspace) {
          workspaceStore.applyRemoteState(
            shared.workspace,
            shared.themeId,
            shared.graphicsProfile,
            shared.customThemes,
            shared.background,
            shared.shortcuts
          );
        }
        if (initialCtx.mode === 'main') {
          const wsCurr = workspaceStore.getSnapshot();
          window.vbApi
            ?.broadcastStateUpdate({
              workspace: wsCurr.layout,
              themeId: wsCurr.themeId,
              graphicsProfile: wsCurr.graphicsProfile,
              customThemes: wsCurr.customThemes,
              background: wsCurr.background,
              shortcuts: wsCurr.shortcuts
            })
            .catch(() => undefined);
          window.vbApi
            ?.engineCall('project.syncGraph', toEngineGraphPayload(projectStore.getSnapshot().project))
            .catch(() => undefined);
        }
      })
      .catch(() => undefined);

    const unsubShared = window.vbApi.onSharedStateUpdate((shared) => {
      if (!shared) return;
      if (shared.project) {
        projectStore.applyRemoteState(shared.project, shared.projectDir, shared.isDirty);
      }
      if (shared.workspace) {
        workspaceStore.applyRemoteState(
          shared.workspace,
          shared.themeId,
          shared.graphicsProfile,
          shared.customThemes,
          shared.background,
          shared.shortcuts
        );
      }
    });
    const unsubTelemetry = window.vbApi.onTelemetry((t) => telemetryStore.update(t));
    const unsubStatus = window.vbApi.onEngineStatus((s) => setEngineStatus(s));
    const unsubClosed =
      initialCtx.mode === 'main'
        ? window.vbApi.onDetachedWindowClosed((winId) => {
            workspaceStore.handleDetachedWindowClosed(winId, true);
          })
        : () => undefined;
    const unsubBounds =
      initialCtx.mode === 'main'
        ? window.vbApi.onWindowBoundsChanged((winId, bounds, displayId) => {
            workspaceStore.updateDetachedWindowBounds(winId, bounds, displayId);
          })
        : () => undefined;

    return () => {
      cancelled = true;
      unsubShared();
      unsubTelemetry();
      unsubStatus();
      unsubClosed();
      unsubBounds();
    };
  }, []);

  if (windowCtx.mode === 'popout') {
    const detWin = wsSnap.layout.detachedWindows.find((d) => d.windowId === windowCtx.windowId);
    const widget = detWin
      ? findWidgetInNode(detWin.root, windowCtx.widgetId ?? '') ??
        (detWin.root.kind === 'widget' ? detWin.root : null)
      : null;

    return (
      <div style={{ width: '100%', height: '100%', padding: 10 }}>
        {widget ? (
          <WidgetFrame widget={widget} isDetachedWindow />
        ) : (
          <div className="vb-glass-panel" style={{ padding: 20, fontSize: 13 }}>
            Synchronizing detached widget...
          </div>
        )}
      </div>
    );
  }

  if (windowCtx.mode === 'workspace') {
    const detWin = wsSnap.layout.detachedWindows.find((d) => d.windowId === windowCtx.windowId);
    return (
      <div style={{ width: '100%', height: '100%', padding: 10 }}>
        {detWin ? (
          <DockContainer node={detWin.root} />
        ) : (
          <div className="vb-glass-panel" style={{ padding: 20, fontSize: 13 }}>
            Synchronizing detached workspace...
          </div>
        )}
      </div>
    );
  }

  return <AppShell engineStatus={engineStatus} onEngineStatusChange={setEngineStatus} />;
};
