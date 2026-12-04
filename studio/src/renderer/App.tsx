import React, { useEffect, useState } from 'react';
import type { ProjectData } from '../shared/projectTypes';
import { AppShell } from './shell/AppShell';
import { projectStore } from './stores/projectStore';
import { telemetryStore } from './stores/telemetryStore';
import { workspaceStore } from './stores/workspaceStore';
import { WidgetFrame } from './workspace/WidgetFrame';
import { findWidgetInNode } from './workspace/layoutModel';

function toEngineGraphPayload(p: ProjectData) {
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

export const App: React.FC = () => {
  const [windowCtx, setWindowCtx] = useState<{
    windowId: string;
    mode: 'main' | 'popout' | 'workspace';
    widgetId?: string;
  }>({ windowId: 'main', mode: 'main' });
  const [wsSnap, setWsSnap] = useState(() => workspaceStore.getSnapshot());

  useEffect(() => workspaceStore.subscribe(setWsSnap), []);

  useEffect(() => {
    workspaceStore.syncDomTheme();

    // Wire ProjectStore -> vb-engine sync & multi-window broadcast
    projectStore.setCallbacks(
      (proj) => {
        void window.vbApi?.engineCall('project.syncGraph', toEngineGraphPayload(proj));
      },
      (project, projectDir, isDirty) => {
        void window.vbApi?.broadcastStateUpdate({ project, projectDir, isDirty });
      }
    );

    workspaceStore.setBroadcastHandler((workspace, themeId, graphicsProfile, customThemes) => {
      void window.vbApi?.broadcastStateUpdate({ workspace, themeId, graphicsProfile, customThemes });
    });

    if (!window.vbApi) return;

    void window.vbApi.getWindowContext().then(setWindowCtx);
    void window.vbApi.getSharedState().then((shared) => {
      if (shared.project) {
        projectStore.applyRemoteState(shared.project, shared.projectDir, shared.isDirty);
      }
      if (shared.workspace) {
        workspaceStore.applyRemoteState(
          shared.workspace,
          shared.themeId,
          shared.graphicsProfile,
          shared.customThemes
        );
      }
    });

    const unsubShared = window.vbApi.onSharedStateUpdate((shared) => {
      projectStore.applyRemoteState(shared.project, shared.projectDir, shared.isDirty);
      workspaceStore.applyRemoteState(
        shared.workspace,
        shared.themeId,
        shared.graphicsProfile,
        shared.customThemes
      );
    });
    const unsubTelemetry = window.vbApi.onTelemetry((t) => telemetryStore.update(t));
    const unsubClosed = window.vbApi.onDetachedWindowClosed((winId) => {
      workspaceStore.handleDetachedWindowClosed(winId, true);
    });
    const unsubBounds = window.vbApi.onWindowBoundsChanged((winId, bounds, displayId) => {
      workspaceStore.updateDetachedWindowBounds(winId, bounds, displayId);
    });

    // Initial sync to engine
    void window.vbApi.engineCall('project.syncGraph', toEngineGraphPayload(projectStore.getSnapshot().project));

    return () => {
      unsubShared();
      unsubTelemetry();
      unsubClosed();
      unsubBounds();
    };
  }, []);

  if (windowCtx.mode === 'popout') {
    const detWin = wsSnap.layout.detachedWindows.find((d) => d.windowId === windowCtx.windowId);
    const widget = detWin ? findWidgetInNode(detWin.root, windowCtx.widgetId ?? '') ?? (detWin.root.kind === 'widget' ? detWin.root : null) : null;

    return (
      <div style={{ width: '100%', height: '100%', padding: 10 }}>
        {widget ? (
          <WidgetFrame widget={widget} isDetachedWindow />
        ) : (
          <div className="vb-glass-panel" style={{ padding: 20 }}>
            Synchronizing detached widget...
          </div>
        )}
      </div>
    );
  }

  return <AppShell />;
};
