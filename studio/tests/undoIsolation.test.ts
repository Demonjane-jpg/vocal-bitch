import { describe, expect, it } from 'vitest';
import { ProjectStore } from '../src/renderer/stores/projectStore';
import { WorkspaceStore } from '../src/renderer/stores/workspaceStore';
import { collectWidgets } from '../src/renderer/workspace/layoutModel';

describe('Strict Isolation Between Project State and Workspace State', () => {
  it('keeps Project Undo/Redo completely separate from Workspace Layout Undo/Redo', () => {
    const proj = new ProjectStore();
    const ws = new WorkspaceStore();

    // 1. Make a project edit (add track)
    const newTrackId = proj.addTrack('Ad-Libs', 'ad_lib');
    expect(proj.getSnapshot().project.tracks.some((t) => t.id === newTrackId)).toBe(true);
    expect(proj.getSnapshot().canUndo).toBe(true);
    expect(ws.getSnapshot().canUndoLayout).toBe(false);

    // 2. Make a workspace layout change (close mixer view)
    ws.closeWidget('w_mixer');
    expect(collectWidgets(ws.getSnapshot().layout.mainRoot).some((w) => w.id === 'w_mixer')).toBe(false);
    expect(ws.getSnapshot().canUndoLayout).toBe(true);

    // Closing mixer view must NOT alter project tracks
    expect(proj.getSnapshot().project.tracks.some((t) => t.id === newTrackId)).toBe(true);

    // 3. Undo layout change -> mixer returns, project track remains intact
    expect(ws.undoLayout()).toBe(true);
    expect(collectWidgets(ws.getSnapshot().layout.mainRoot).some((w) => w.id === 'w_mixer')).toBe(true);
    expect(proj.getSnapshot().project.tracks.some((t) => t.id === newTrackId)).toBe(true);

    // 4. Undo project edit -> track removed, layout remains intact
    expect(proj.undo()).toBe(true);
    expect(proj.getSnapshot().project.tracks.some((t) => t.id === newTrackId)).toBe(false);
    expect(collectWidgets(ws.getSnapshot().layout.mainRoot).some((w) => w.id === 'w_mixer')).toBe(true);
  });

  it('performs non-destructive clip split and undo without altering asset metadata', () => {
    const proj = new ProjectStore();
    const clipId = proj.addAssetAndClip(
      1,
      {
        sourceId: 'src_test',
        name: 'LeadTake.wav',
        relativePath: 'audio/originals/LeadTake.wav',
        absolutePath: 'C:/tmp/LeadTake.wav',
        sampleRate: 48000,
        originalSampleRate: 48000,
        frameCount: 96000,
        isOriginalRecording: true,
        createdAt: new Date().toISOString()
      },
      0
    );

    const didSplit = proj.splitClipAtSample(1, clipId, 48000);
    expect(didSplit).toBe(true);
    const clipsAfterSplit = proj.getSnapshot().project.tracks[0].clips;
    expect(clipsAfterSplit.length).toBe(2);
    expect(clipsAfterSplit[0].durationSamples).toBe(48000);
    expect(clipsAfterSplit[1].sourceOffsetSamples).toBe(48000);
    expect(clipsAfterSplit[1].durationSamples).toBe(48000);

    // Asset length remains untouched
    expect(proj.getSnapshot().project.assets['src_test'].frameCount).toBe(96000);

    proj.undo();
    expect(proj.getSnapshot().project.tracks[0].clips.length).toBe(1);
    expect(proj.getSnapshot().project.tracks[0].clips[0].durationSamples).toBe(96000);
  });
});
