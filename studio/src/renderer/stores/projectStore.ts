import {
  createDefaultProject,
  createDefaultTrackEffects,
  MASTERING_PRESETS,
  normalizeProjectData,
  TRACK_ROLE_COLORS,
  type AudioAsset,
  type AudioClip,
  type AutomationLane,
  type CompSegment,
  type LyricsData,
  type MasteringParams,
  type ProjectData,
  type ProjectTrack,
  type TrackEffectsParams,
  type TrackRole,
  type VocalTake
} from '../../shared/projectTypes';

const MAX_UNDO_HISTORY = 100;

export interface ProjectStoreSnapshot {
  project: ProjectData;
  projectDir: string | null;
  isDirty: boolean;
  selectedTrackId: number | null;
  selectedClipId: number | null;
  canUndo: boolean;
  canRedo: boolean;
}

type ProjectListener = (snap: ProjectStoreSnapshot) => void;

export class ProjectStore {
  private project: ProjectData;
  private projectDir: string | null = null;
  private isDirty = false;
  private selectedTrackId: number | null = 1;
  private selectedClipId: number | null = null;
  private undoStack: ProjectData[] = [];
  private redoStack: ProjectData[] = [];
  private listeners = new Set<ProjectListener>();
  private syncHandler: ((proj: ProjectData) => void) | null = null;
  private broadcastHandler: ((proj: ProjectData, dir: string | null, dirty: boolean) => void) | null = null;

  constructor(initial?: ProjectData) {
    this.project = initial ?? createDefaultProject();
    this.selectedTrackId = this.project.tracks[0]?.id ?? null;
  }

  public setCallbacks(
    syncToEngine: (proj: ProjectData) => void,
    broadcastShared: (proj: ProjectData, dir: string | null, dirty: boolean) => void
  ): void {
    this.syncHandler = syncToEngine;
    this.broadcastHandler = broadcastShared;
  }

  public getSnapshot(): ProjectStoreSnapshot {
    return {
      project: this.project,
      projectDir: this.projectDir,
      isDirty: this.isDirty,
      selectedTrackId: this.selectedTrackId,
      selectedClipId: this.selectedClipId,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0
    };
  }

  public subscribe(cb: ProjectListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(syncEngine = true, broadcast = true): void {
    const snap = this.getSnapshot();
    for (const cb of this.listeners) cb(snap);
    if (syncEngine && this.syncHandler) this.syncHandler(this.project);
    if (broadcast && this.broadcastHandler) this.broadcastHandler(this.project, this.projectDir, this.isDirty);
  }

  public applyRemoteState(project: ProjectData, projectDir: string | null, isDirty: boolean): void {
    this.project = normalizeProjectData(project);
    this.projectDir = projectDir;
    this.isDirty = isDirty;
    this.emit(false, false);
  }

  public loadProject(project: ProjectData, projectDir: string | null): void {
    this.project = normalizeProjectData(project);
    this.projectDir = projectDir;
    this.isDirty = false;
    this.undoStack = [];
    this.redoStack = [];
    this.selectedTrackId = this.project.tracks[0]?.id ?? null;
    this.selectedClipId = null;
    this.emit(true, true);
  }

  public pushUndoCheckpoint(): void {
    this.undoStack.push(this.project);
    if (this.undoStack.length > MAX_UNDO_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.emit(false, false);
  }

  public markSaved(projectDir: string, savedAt: string): void {
    this.projectDir = projectDir;
    this.project = { ...this.project, modifiedAt: savedAt };
    this.isDirty = false;
    this.emit(false, true);
  }

  private mutate(recordUndo: boolean, mutator: (draft: ProjectData) => ProjectData): void {
    if (recordUndo) {
      this.undoStack.push(this.project);
      if (this.undoStack.length > MAX_UNDO_HISTORY) this.undoStack.shift();
      this.redoStack = [];
    }
    this.project = {
      ...mutator(this.project),
      modifiedAt: new Date().toISOString()
    };
    this.isDirty = true;
    this.emit(true, true);
  }

  public undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(this.project);
    this.project = prev;
    this.isDirty = true;
    this.emit(true, true);
    return true;
  }

  public redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.project);
    this.project = next;
    this.isDirty = true;
    this.emit(true, true);
    return true;
  }

  public selectTrack(trackId: number | null): void {
    this.selectedTrackId = trackId;
    this.emit(false, false);
  }

  public selectClip(clipId: number | null): void {
    this.selectedClipId = clipId;
    this.emit(false, false);
  }

  public addTrack(name: string, role: TrackRole): number {
    let createdId = 0;
    this.mutate(true, (p) => {
      createdId = p.nextTrackId;
      const track: ProjectTrack = {
        id: createdId,
        name,
        role,
        color: TRACK_ROLE_COLORS[role],
        volumeDb: 0,
        pan: 0,
        mute: false,
        solo: false,
        armed: role === 'lead_vocal',
        monitorInput: false,
        isReference: role === 'reference',
        inputGainDb: 0,
        sendReverb: 0,
        sendDelay: 0,
        effects: createDefaultTrackEffects(),
        automation: [],
        takes: [],
        compSegments: [],
        clips: []
      };
      return { ...p, nextTrackId: createdId + 1, tracks: [...p.tracks, track] };
    });
    this.selectedTrackId = createdId;
    return createdId;
  }

  public removeTrack(trackId: number): void {
    this.mutate(true, (p) => ({
      ...p,
      tracks: p.tracks.filter((t) => t.id !== trackId)
    }));
  }

  public updateTrack(trackId: number, patch: Partial<ProjectTrack>, recordUndo = false): void {
    this.mutate(recordUndo, (p) => ({
      ...p,
      tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t))
    }));
  }

  public addAssetAndClip(
    trackId: number,
    asset: AudioAsset,
    timelineStartSamples: number,
    clipName?: string
  ): number {
    let newClipId = 0;
    this.mutate(true, (p) => {
      newClipId = p.nextClipId;
      const clip: AudioClip = {
        id: newClipId,
        name: clipName ?? asset.name,
        sourceId: asset.sourceId,
        sourceOffsetSamples: 0,
        timelineStartSamples: Math.max(0, Math.round(timelineStartSamples)),
        durationSamples: asset.frameCount,
        gainDb: 0,
        fadeInSamples: 0,
        fadeOutSamples: 0,
        fadeCurve: 'equal_power',
        muted: false
      };
      return {
        ...p,
        nextClipId: newClipId + 1,
        assets: { ...p.assets, [asset.sourceId]: asset },
        tracks: p.tracks.map((t) =>
          t.id === trackId ? { ...t, clips: [...t.clips, clip] } : t
        )
      };
    });
    this.selectedClipId = newClipId;
    return newClipId;
  }

  public updateClip(
    trackId: number,
    clipId: number,
    patch: Partial<AudioClip>,
    recordUndo = true
  ): void {
    this.mutate(recordUndo, (p) => ({
      ...p,
      tracks: p.tracks.map((t) =>
        t.id === trackId
          ? {
              ...t,
              clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c))
            }
          : t
      )
    }));
  }

  public moveClip(
    fromTrackId: number,
    toTrackId: number,
    clipId: number,
    newStartSamples: number,
    recordUndo = true
  ): void {
    this.mutate(recordUndo, (p) => {
      let moved: AudioClip | null = null;
      const stripped = p.tracks.map((t) => {
        if (t.id !== fromTrackId) return t;
        const found = t.clips.find((c) => c.id === clipId);
        if (found) moved = { ...found, timelineStartSamples: Math.max(0, Math.round(newStartSamples)) };
        return { ...t, clips: t.clips.filter((c) => c.id !== clipId) };
      });
      if (!moved) return p;
      return {
        ...p,
        tracks: stripped.map((t) =>
          t.id === toTrackId ? { ...t, clips: [...t.clips, moved!] } : t
        )
      };
    });
  }

  public splitClipAtSample(trackId: number, clipId: number, splitSample: number): boolean {
    let didSplit = false;
    this.mutate(true, (p) => {
      let nextId = p.nextClipId;
      const tracks = p.tracks.map((t) => {
        if (t.id !== trackId) return t;
        const idx = t.clips.findIndex((c) => c.id === clipId);
        if (idx < 0) return t;
        const clip = t.clips[idx];
        const rel = Math.round(splitSample - clip.timelineStartSamples);
        if (rel <= 128 || rel >= clip.durationSamples - 128) return t;

        didSplit = true;
        const left: AudioClip = {
          ...clip,
          durationSamples: rel,
          fadeOutSamples: Math.min(clip.fadeOutSamples, rel)
        };
        const right: AudioClip = {
          ...clip,
          id: nextId++,
          name: `${clip.name} (2)`,
          sourceOffsetSamples: clip.sourceOffsetSamples + rel,
          timelineStartSamples: clip.timelineStartSamples + rel,
          durationSamples: clip.durationSamples - rel,
          fadeInSamples: Math.min(clip.fadeInSamples, clip.durationSamples - rel)
        };
        const nextClips = [...t.clips];
        nextClips.splice(idx, 1, left, right);
        return { ...t, clips: nextClips };
      });
      return didSplit ? { ...p, nextClipId: nextId, tracks } : p;
    });
    return didSplit;
  }

  public duplicateClip(trackId: number, clipId: number): number | null {
    let createdId: number | null = null;
    this.mutate(true, (p) => {
      let nextId = p.nextClipId;
      const tracks = p.tracks.map((t) => {
        if (t.id !== trackId) return t;
        const clip = t.clips.find((c) => c.id === clipId);
        if (!clip) return t;
        createdId = nextId++;
        const copy: AudioClip = {
          ...clip,
          id: createdId,
          name: `${clip.name} Copy`,
          timelineStartSamples: clip.timelineStartSamples + clip.durationSamples
        };
        return { ...t, clips: [...t.clips, copy] };
      });
      return { ...p, nextClipId: nextId, tracks };
    });
    return createdId;
  }

  public deleteClip(trackId: number, clipId: number): void {
    this.mutate(true, (p) => ({
      ...p,
      tracks: p.tracks.map((t) =>
        t.id === trackId ? { ...t, clips: t.clips.filter((c) => c.id !== clipId) } : t
      )
    }));
    if (this.selectedClipId === clipId) this.selectedClipId = null;
  }

  public setTransportSettings(patch: {
    tempoBpm?: number;
    musicalKey?: string;
    metronomeEnabled?: boolean;
    metronomeVolumeDb?: number;
    loopEnabled?: boolean;
    loopStartSamples?: number;
    loopEndSamples?: number;
    masterVolumeDb?: number;
    sampleRate?: number;
  }): void {
    this.mutate(false, (p) => ({ ...p, ...patch }));
  }

  public updateTrackEffects(trackId: number, effects: TrackEffectsParams, recordUndo = true): void {
    this.mutate(recordUndo, (p) => ({
      ...p,
      tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, effects } : t))
    }));
  }

  public addTake(trackId: number, take: VocalTake): void {
    this.mutate(true, (p) => ({
      ...p,
      tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, takes: [...t.takes, take] } : t))
    }));
  }

  public updateTake(trackId: number, takeId: string, patch: Partial<VocalTake>): void {
    this.mutate(true, (p) => ({
      ...p,
      tracks: p.tracks.map((t) =>
        t.id === trackId
          ? { ...t, takes: t.takes.map((tk) => (tk.id === takeId ? { ...tk, ...patch } : tk)) }
          : t
      )
    }));
  }

  public applyCompToTrack(trackId: number, segments: CompSegment[]): void {
    this.mutate(true, (p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (!track) return p;
      let nextClipId = p.nextClipId;
      const sr = p.sampleRate || 48000;
      const compiledClips: AudioClip[] = [];

      const sorted = [...segments].sort((a, b) => a.startSample - b.startSample);
      for (let i = 0; i < sorted.length; i++) {
        const seg = sorted[i];
        const take = track.takes.find((tk) => tk.id === seg.takeId);
        if (!take) continue;
        const dur = Math.max(256, Math.round(seg.endSample - seg.startSample));
        const offsetInTake = Math.max(0, Math.round(seg.startSample - take.startSample));
        const xfadeSamples = Math.min(Math.floor(dur / 3), Math.round((seg.crossfadeMs / 1000) * sr));
        compiledClips.push({
          id: nextClipId++,
          name: `${take.name} (Comp)`,
          sourceId: take.sourceId,
          sourceOffsetSamples: offsetInTake,
          timelineStartSamples: Math.max(0, Math.round(seg.startSample)),
          durationSamples: Math.min(dur, Math.max(256, take.durationSamples - offsetInTake)),
          gainDb: 0,
          fadeInSamples: i > 0 ? xfadeSamples : Math.min(xfadeSamples, 240),
          fadeOutSamples: i < sorted.length - 1 ? xfadeSamples : Math.min(xfadeSamples, 240),
          fadeCurve: 'equal_power',
          muted: false
        });
      }

      return {
        ...p,
        nextClipId,
        tracks: p.tracks.map((t) =>
          t.id === trackId ? { ...t, compSegments: sorted, clips: compiledClips } : t
        )
      };
    });
  }

  public updateLyrics(lyrics: LyricsData, recordUndo = true): void {
    this.mutate(recordUndo, (p) => ({ ...p, lyrics }));
  }

  public updateMastering(mastering: MasteringParams, recordUndo = true): void {
    this.mutate(recordUndo, (p) => ({ ...p, mastering }));
  }

  public applyMasteringPreset(presetId: string): void {
    const found = MASTERING_PRESETS.find((pr) => pr.id === presetId);
    if (!found) return;
    const copy = JSON.parse(JSON.stringify(found.params)) as MasteringParams;
    this.mutate(true, (p) => ({ ...p, mastering: copy }));
  }

  public toggleReferenceAudition(active?: boolean): void {
    this.mutate(false, (p) => ({
      ...p,
      referenceAuditionActive: active !== undefined ? active : !p.referenceAuditionActive
    }));
  }

  public setTrackSends(
    trackId: number,
    sends: { sendReverb?: number; sendDelay?: number },
    recordUndo = false
  ): void {
    this.mutate(recordUndo, (p) => ({
      ...p,
      tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, ...sends } : t))
    }));
  }

  public setTrackAutomation(trackId: number, lane: AutomationLane, recordUndo = true): void {
    this.mutate(recordUndo, (p) => ({
      ...p,
      tracks: p.tracks.map((t) => {
        if (t.id !== trackId) return t;
        const rest = t.automation.filter((a) => a.param !== lane.param);
        return {
          ...t,
          automation: lane.points.length > 0 ? [...rest, lane] : rest
        };
      })
    }));
  }
}

export const projectStore = new ProjectStore();
