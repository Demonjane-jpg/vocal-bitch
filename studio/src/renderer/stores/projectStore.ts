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

export interface ActiveRecordingSession {
  trackId: number;
  sourceId: string;
  filePath: string;
  relativePath: string;
  startSample: number;
  sampleRate: number;
  takeName: string;
}

export interface ProjectStoreSnapshot {
  project: ProjectData;
  projectDir: string | null;
  isDirty: boolean;
  selectedTrackId: number | null;
  selectedClipId: number | null;
  activeRecording: ActiveRecordingSession | null;
  canUndo: boolean;
  canRedo: boolean;
}

export interface StemTrackInsert {
  name: string;
  role: TrackRole;
  asset: AudioAsset;
  timelineStartSamples: number;
  sourceOffsetSamples?: number;
  durationSamples?: number;
  clipName?: string;
  armed?: boolean;
  volumeDb?: number;
}

type ProjectListener = (snap: ProjectStoreSnapshot) => void;

export interface StopRecordingOutcome {
  committed: boolean;
  message?: string;
  droppedFrames?: number;
  peakDb?: number;
  activeRmsDb?: number;
  detectedBandwidthHz?: number;
  autoGainAppliedDb?: number;
  trackId?: number;
  clipId?: number;
  sourceId?: string;
}

export class ProjectStore {
  private project: ProjectData;
  private savedProjectRef: ProjectData;
  private projectDir: string | null = null;
  private isDirty = false;
  private selectedTrackId: number | null = 1;
  private selectedClipId: number | null = null;
  private activeRecording: ActiveRecordingSession | null = null;
  private stopInFlight: Promise<StopRecordingOutcome> | null = null;
  private undoStack: ProjectData[] = [];
  private redoStack: ProjectData[] = [];
  private listeners = new Set<ProjectListener>();
  private syncHandler: ((proj: ProjectData) => void) | null = null;
  private broadcastHandler: ((proj: ProjectData, dir: string | null, dirty: boolean) => void) | null = null;
  private syncScheduled = false;

  constructor(initial?: ProjectData) {
    this.project = initial ?? createDefaultProject();
    this.savedProjectRef = this.project;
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
      activeRecording: this.activeRecording,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0
    };
  }

  public subscribe(cb: ProjectListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private reconcileSelection(): void {
    if (this.selectedTrackId !== null && !this.project.tracks.some((t) => t.id === this.selectedTrackId)) {
      this.selectedTrackId = this.project.tracks[0]?.id ?? null;
    }
    if (this.selectedClipId !== null) {
      const exists = this.project.tracks.some((t) => t.clips.some((c) => c.id === this.selectedClipId));
      if (!exists) this.selectedClipId = null;
    }
  }

  private scheduleEngineSync(immediate = false): void {
    if (!this.syncHandler) return;
    if (immediate) {
      this.syncScheduled = false;
      this.syncHandler(this.project);
      return;
    }
    if (this.syncScheduled) return;
    this.syncScheduled = true;
    queueMicrotask(() => {
      if (!this.syncScheduled) return;
      this.syncScheduled = false;
      this.syncHandler?.(this.project);
    });
  }

  private emit(syncEngine = true, broadcast = true, immediateSync = false): void {
    this.reconcileSelection();
    const snap = this.getSnapshot();
    for (const cb of this.listeners) {
      try {
        cb(snap);
      } catch (err) {
        console.error('[ProjectStore listener error]', err);
      }
    }
    if (syncEngine) this.scheduleEngineSync(immediateSync);
    if (broadcast && this.broadcastHandler) {
      this.broadcastHandler(this.project, this.projectDir, this.isDirty);
    }
  }

  public applyRemoteState(project: ProjectData, projectDir: string | null, isDirty: boolean): void {
    const normalized = normalizeProjectData(project);
    if (normalized.id !== this.project.id) {
      this.undoStack = [];
      this.redoStack = [];
      this.activeRecording = null;
    }
    this.project = normalized;
    this.projectDir = projectDir;
    this.isDirty = isDirty;
    if (!isDirty) this.savedProjectRef = this.project;
    this.emit(false, false);
  }

  public loadProject(project: ProjectData, projectDir: string | null): void {
    this.project = normalizeProjectData(project);
    this.savedProjectRef = this.project;
    this.projectDir = projectDir;
    this.isDirty = false;
    this.activeRecording = null;
    this.undoStack = [];
    this.redoStack = [];
    this.selectedTrackId = this.project.tracks[0]?.id ?? null;
    this.selectedClipId = null;
    this.emit(true, true, true);
  }

  public pushUndoCheckpoint(): void {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top === this.project) return;
    this.undoStack.push(this.project);
    if (this.undoStack.length > MAX_UNDO_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.emit(false, false);
  }

  public markSaved(projectDir: string, savedAt: string, updatedProject?: ProjectData, expectedRef?: ProjectData): void {
    this.projectDir = projectDir;
    const mutatedDuringSave = expectedRef !== undefined && expectedRef !== this.project;
    if (!mutatedDuringSave) {
      this.project = updatedProject
        ? normalizeProjectData({ ...updatedProject, modifiedAt: savedAt })
        : { ...this.project, modifiedAt: savedAt };
      this.savedProjectRef = this.project;
      this.isDirty = false;
    } else if (updatedProject) {
      // Preserve concurrent user edits while updating relocated asset paths
      this.project = {
        ...this.project,
        assets: { ...updatedProject.assets, ...this.project.assets }
      };
    }
    this.emit(false, true);
  }

  private mutate(
    recordUndo: boolean,
    mutator: (draft: ProjectData) => ProjectData,
    options: { syncEngine?: boolean; beforeEmit?: () => void; immediateSync?: boolean } = {}
  ): boolean {
    const prev = this.project;
    const draft = mutator(prev);
    if (draft === prev) return false;

    if (recordUndo) {
      this.undoStack.push(prev);
      if (this.undoStack.length > MAX_UNDO_HISTORY) this.undoStack.shift();
      this.redoStack = [];
    }
    this.project = {
      ...draft,
      modifiedAt: new Date().toISOString()
    };
    this.isDirty = true;
    options.beforeEmit?.();
    this.emit(options.syncEngine !== false, true, Boolean(options.immediateSync));
    return true;
  }

  public undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(this.project);
    this.project = prev;
    this.isDirty = this.project !== this.savedProjectRef;
    this.emit(true, true, true);
    return true;
  }

  public redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.project);
    this.project = next;
    this.isDirty = this.project !== this.savedProjectRef;
    this.emit(true, true, true);
    return true;
  }

  public selectTrack(trackId: number | null): void {
    if (this.selectedTrackId === trackId) return;
    this.selectedTrackId = trackId;
    this.emit(false, false);
  }

  public selectClip(clipId: number | null): void {
    if (this.selectedClipId === clipId) return;
    this.selectedClipId = clipId;
    this.emit(false, false);
  }

  public setActiveRecording(session: ActiveRecordingSession | null): void {
    this.activeRecording = session;
    this.emit(false, false);
  }

  public getActiveRecording(): ActiveRecordingSession | null {
    return this.activeRecording;
  }

  /**
   * Stops playback AND commits any active recorded WAV take into the project atomically
   * so stopping from Transport, AppShell Stop All, MinimizeShelf, or Space never loses a take.
   */
  public async stopAndCommitRecording(opts?: { autoLevelQuietTake?: boolean }): Promise<StopRecordingOutcome> {
    if (this.stopInFlight) return this.stopInFlight;
    const autoLevel = opts?.autoLevelQuietTake !== false;
    const run = async (): Promise<StopRecordingOutcome> => {
      const api = typeof window !== 'undefined' ? window.vbApi : undefined;
      if (!api) {
        this.setActiveRecording(null);
        return { committed: false };
      }

      const meta = this.activeRecording;
      if (!meta) {
        await api.engineCall('transport.stop');
        return { committed: false };
      }

      this.setActiveRecording(null);
      try {
        const res = (await api.engineCall('record.stop', {
          loadIntoSourceCache: true,
          sourceId: meta.sourceId
        })) as { filePath: string; framesWritten: number; droppedFrames: number };

        const frames = Number(res?.framesWritten ?? 0);
        const dropped = Number(res?.droppedFrames ?? 0);
        if (frames <= 0) {
          return {
            committed: false,
            droppedFrames: dropped,
            message: 'Recording stopped with 0 audio frames captured. Check microphone input.'
          };
        }

        const now = new Date().toISOString();
        const fileName = meta.filePath.split(/[/\\]/).pop() || `${meta.takeName}.wav`;
        const sr = meta.sampleRate || this.project.sampleRate || 48000;
        const asset: AudioAsset = {
          sourceId: meta.sourceId,
          name: fileName,
          relativePath: meta.relativePath,
          absolutePath: res.filePath || meta.filePath,
          sampleRate: sr,
          originalSampleRate: sr,
          frameCount: frames,
          isOriginalRecording: true,
          createdAt: now
        };
        const take: VocalTake = {
          id: `tk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          name: meta.takeName,
          sourceId: meta.sourceId,
          recordedAt: now,
          startSample: meta.startSample,
          durationSamples: frames,
          favorite: false,
          rejected: false,
          notes: ''
        };
        // Non-destructively measure loudness & bandwidth (leaves audio/originals/ WAV untouched!).
        let peakDb: number | undefined;
        let activeRmsDb: number | undefined;
        let detectedBandwidthHz: number | undefined;
        let autoGainAppliedDb = 0;
        try {
          const m = (await api.engineCall('audio.analyzeClipMetrics', {
            sourceId: meta.sourceId,
            startSample: 0,
            endSample: -1
          })) as {
            peakDb?: number;
            rmsDb?: number;
            activeRmsDb?: number;
            clippingSamples?: number;
            noiseFloorDb?: number;
            silenceRatio?: number;
            detectedBandwidthHz?: number;
            mudEnergyRatio?: number;
          } | null;
          if (m && typeof m.peakDb === 'number' && Number.isFinite(m.peakDb)) {
            peakDb = m.peakDb;
            activeRmsDb = typeof m.activeRmsDb === 'number' && Number.isFinite(m.activeRmsDb) ? m.activeRmsDb : m.rmsDb;
            detectedBandwidthHz =
              typeof m.detectedBandwidthHz === 'number' && Number.isFinite(m.detectedBandwidthHz)
                ? m.detectedBandwidthHz
                : undefined;
            take.metrics = {
              peakDb: m.peakDb,
              rmsDb: Number.isFinite(m.rmsDb) ? m.rmsDb! : m.peakDb,
              activeRmsDb,
              clippingSamples: Number.isFinite(m.clippingSamples) ? m.clippingSamples! : 0,
              noiseFloorDb: Number.isFinite(m.noiseFloorDb) ? m.noiseFloorDb! : -90,
              silenceRatio: Number.isFinite(m.silenceRatio) ? m.silenceRatio! : 0,
              detectedBandwidthHz,
              mudEnergyRatio: m.mudEnergyRatio
            };
            // Auto-level whisper-quiet mics (< -18 dBFS peak) via non-destructive clip gainDb targeting -6 dBFS peak.
            if (autoLevel && peakDb > -72 && peakDb < -16) {
              autoGainAppliedDb = Math.round(Math.min(24, Math.max(0, -6 - peakDb)) * 2) / 2;
            }
          }
        } catch {
          // Non-fatal if metrics call unsupported in mocks
        }

        const targetTrack =
          this.project.tracks.find((t) => t.id === meta.trackId) ??
          this.project.tracks.find((t) => t.armed && !t.isReference) ??
          this.project.tracks.find((t) => !t.isReference);

        let committedClipId = 0;
        if (targetTrack) {
          committedClipId = this.addRecordedTake(targetTrack.id, asset, take, meta.takeName, autoGainAppliedDb);
        }

        const lvlNote = autoGainAppliedDb > 0.5 ? ` · Auto-leveled +${autoGainAppliedDb.toFixed(1)} dB (non-destructive)` : '';
        const warn =
          dropped > 0
            ? `Saved ${meta.takeName} (${(frames / sr).toFixed(2)}s)${lvlNote} — WARNING: ${dropped} audio frames dropped.`
            : `Saved ${meta.takeName} (${(frames / sr).toFixed(2)}s)${lvlNote}.`;
        return {
          committed: true,
          droppedFrames: dropped,
          message: warn,
          peakDb,
          activeRmsDb,
          detectedBandwidthHz,
          autoGainAppliedDb,
          trackId: targetTrack?.id,
          clipId: committedClipId || undefined,
          sourceId: meta.sourceId
        };
      } catch (err) {
        try {
          await api.engineCall('transport.stop');
        } catch {
          // ignore secondary stop error
        }
        throw err;
      }
    };

    this.stopInFlight = run().finally(() => {
      this.stopInFlight = null;
    });
    return this.stopInFlight;
  }

  public addTrack(name: string, role: TrackRole, opts: Partial<ProjectTrack> = {}): number {
    let createdId = 0;
    this.mutate(
      true,
      (p) => {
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
          clips: [],
          ...opts
        };
        return { ...p, nextTrackId: createdId + 1, tracks: [...p.tracks, track] };
      },
      {
        beforeEmit: () => {
          this.selectedTrackId = createdId;
        }
      }
    );
    return createdId;
  }

  public setExclusiveArmedTrack(trackId: number): void {
    this.mutate(false, (p) => {
      if (!p.tracks.some((t) => t.id === trackId && !t.isReference)) return p;
      return {
        ...p,
        tracks: p.tracks.map((t) => ({
          ...t,
          armed: !t.isReference && t.id === trackId
        }))
      };
    });
  }

  public removeTrack(trackId: number): void {
    this.mutate(true, (p) => {
      if (!p.tracks.some((t) => t.id === trackId)) return p;
      return {
        ...p,
        tracks: p.tracks.filter((t) => t.id !== trackId)
      };
    });
  }

  public updateTrack(trackId: number, patch: Partial<ProjectTrack>, recordUndo = false): void {
    this.mutate(recordUndo, (p) => {
      if (!p.tracks.some((t) => t.id === trackId)) return p;
      return {
        ...p,
        tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t))
      };
    });
  }

  public addAssetAndClip(
    trackId: number,
    asset: AudioAsset,
    timelineStartSamples: number,
    clipName?: string,
    clipOpts?: Partial<AudioClip>
  ): number {
    let newClipId = 0;
    this.mutate(
      true,
      (p) => {
        if (!p.tracks.some((t) => t.id === trackId)) return p;
        newClipId = p.nextClipId;
        const clip: AudioClip = {
          id: newClipId,
          name: clipName ?? asset.name,
          sourceId: asset.sourceId,
          sourceOffsetSamples: 0,
          timelineStartSamples: Math.max(0, Math.round(timelineStartSamples)),
          durationSamples: Math.max(0, Math.round(asset.frameCount)),
          gainDb: 0,
          fadeInSamples: 0,
          fadeOutSamples: 0,
          fadeCurve: 'equal_power',
          muted: false,
          ...clipOpts
        };
        return {
          ...p,
          nextClipId: newClipId + 1,
          assets: { ...p.assets, [asset.sourceId]: asset },
          tracks: p.tracks.map((t) =>
            t.id === trackId ? { ...t, clips: [...t.clips, clip] } : t
          )
        };
      },
      {
        beforeEmit: () => {
          if (newClipId > 0) this.selectedClipId = newClipId;
        }
      }
    );
    return newClipId;
  }

  /** Atomic 1-undo operation adding asset, clip, and VocalTake entry together. */
  public addRecordedTake(
    trackId: number,
    asset: AudioAsset,
    take: VocalTake,
    clipName?: string,
    initialGainDb = 0
  ): number {
    let newClipId = 0;
    const safeGain = Number.isFinite(initialGainDb) ? Math.max(-24, Math.min(24, initialGainDb)) : 0;
    this.mutate(
      true,
      (p) => {
        if (!p.tracks.some((t) => t.id === trackId)) return p;
        newClipId = p.nextClipId;
        const clip: AudioClip = {
          id: newClipId,
          name: clipName ?? take.name,
          sourceId: asset.sourceId,
          sourceOffsetSamples: 0,
          timelineStartSamples: Math.max(0, Math.round(take.startSample)),
          durationSamples: Math.max(0, Math.round(asset.frameCount)),
          gainDb: safeGain,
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
            t.id === trackId
              ? { ...t, clips: [...t.clips, clip], takes: [...t.takes, take] }
              : t
          )
        };
      },
      {
        beforeEmit: () => {
          this.selectedTrackId = trackId;
          if (newClipId > 0) this.selectedClipId = newClipId;
        }
      }
    );
    return newClipId;
  }

  /** Atomic 1-undo helper creating a track, registering its asset, and adding its clip. */
  public addTrackWithAssetAndClip(
    name: string,
    role: TrackRole,
    asset: AudioAsset,
    timelineStartSamples = 0,
    clipName?: string,
    trackOpts: Partial<ProjectTrack> = {},
    clipOpts: Partial<AudioClip> = {}
  ): { trackId: number; clipId: number } {
    let trackId = 0;
    let clipId = 0;
    this.mutate(
      true,
      (p) => {
        trackId = p.nextTrackId;
        clipId = p.nextClipId;
        const clip: AudioClip = {
          id: clipId,
          name: clipName ?? asset.name,
          sourceId: asset.sourceId,
          sourceOffsetSamples: 0,
          timelineStartSamples: Math.max(0, Math.round(timelineStartSamples)),
          durationSamples: Math.max(0, Math.round(asset.frameCount)),
          gainDb: 0,
          fadeInSamples: 0,
          fadeOutSamples: 0,
          fadeCurve: 'equal_power',
          muted: false,
          ...clipOpts
        };
        const track: ProjectTrack = {
          id: trackId,
          name,
          role,
          color: TRACK_ROLE_COLORS[role],
          volumeDb: 0,
          pan: 0,
          mute: false,
          solo: false,
          armed: false,
          monitorInput: false,
          isReference: role === 'reference',
          inputGainDb: 0,
          sendReverb: 0,
          sendDelay: 0,
          effects: createDefaultTrackEffects(),
          automation: [],
          takes: [],
          compSegments: [],
          clips: [clip],
          ...trackOpts
        };
        return {
          ...p,
          nextTrackId: trackId + 1,
          nextClipId: clipId + 1,
          assets: { ...p.assets, [asset.sourceId]: asset },
          tracks: [...p.tracks, track]
        };
      },
      {
        beforeEmit: () => {
          this.selectedTrackId = trackId;
          this.selectedClipId = clipId;
        }
      }
    );
    return { trackId, clipId };
  }

  /** Atomic 1-undo helper for inserting multiple stem tracks and optionally muting the source clip. */
  public addMultipleStemTracks(
    stems: StemTrackInsert[],
    muteOriginal?: { trackId: number; clipId: number }
  ): void {
    if (stems.length === 0) return;
    let firstTrackId: number | null = null;
    this.mutate(
      true,
      (p) => {
        let nextTrackId = p.nextTrackId;
        let nextClipId = p.nextClipId;
        const nextAssets = { ...p.assets };
        const baseTracks = muteOriginal
          ? p.tracks.map((t) =>
              t.id === muteOriginal.trackId
                ? {
                    ...t,
                    clips: t.clips.map((c) =>
                      c.id === muteOriginal.clipId ? { ...c, muted: true } : c
                    )
                  }
                : t
            )
          : p.tracks;
        const addedTracks: ProjectTrack[] = stems.map((s) => {
          const tid = nextTrackId++;
          const cid = nextClipId++;
          if (firstTrackId === null) firstTrackId = tid;
          nextAssets[s.asset.sourceId] = s.asset;
          const clip: AudioClip = {
            id: cid,
            name: s.clipName ?? s.asset.name,
            sourceId: s.asset.sourceId,
            sourceOffsetSamples: Math.max(0, Math.round(s.sourceOffsetSamples ?? 0)),
            timelineStartSamples: Math.max(0, Math.round(s.timelineStartSamples)),
            durationSamples: Math.max(
              0,
              Math.round(s.durationSamples ?? s.asset.frameCount)
            ),
            gainDb: 0,
            fadeInSamples: 0,
            fadeOutSamples: 0,
            fadeCurve: 'equal_power',
            muted: false
          };
          return {
            id: tid,
            name: s.name,
            role: s.role,
            color: TRACK_ROLE_COLORS[s.role],
            volumeDb: s.volumeDb ?? 0,
            pan: 0,
            mute: false,
            solo: false,
            armed: s.armed ?? false,
            monitorInput: false,
            isReference: s.role === 'reference',
            inputGainDb: 0,
            sendReverb: 0,
            sendDelay: 0,
            effects: createDefaultTrackEffects(),
            automation: [],
            takes: [],
            compSegments: [],
            clips: [clip]
          };
        });
        return {
          ...p,
          nextTrackId,
          nextClipId,
          assets: nextAssets,
          tracks: [...baseTracks, ...addedTracks]
        };
      },
      {
        beforeEmit: () => {
          if (firstTrackId !== null) this.selectedTrackId = firstTrackId;
        }
      }
    );
  }

  public updateClip(
    trackId: number,
    clipId: number,
    patch: Partial<AudioClip>,
    recordUndo = true
  ): void {
    this.mutate(recordUndo, (p) => {
      const tr = p.tracks.find((t) => t.id === trackId);
      if (!tr || !tr.clips.some((c) => c.id === clipId)) return p;
      return {
        ...p,
        tracks: p.tracks.map((t) =>
          t.id === trackId
            ? {
                ...t,
                clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c))
              }
            : t
        )
      };
    });
  }

  public moveClip(
    fromTrackId: number,
    toTrackId: number,
    clipId: number,
    newStartSamples: number,
    recordUndo = true
  ): void {
    this.mutate(recordUndo, (p) => {
      // Validate destination track exists BEFORE removing from source (prevents orphaned clip deletion!)
      if (!p.tracks.some((t) => t.id === toTrackId)) return p;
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
        const rightDur = clip.durationSamples - rel;
        const left: AudioClip = {
          ...clip,
          durationSamples: rel,
          fadeInSamples: Math.min(clip.fadeInSamples, rel),
          fadeOutSamples: 0 // Interior split seam starts clean (no artificial fade dip)
        };
        const right: AudioClip = {
          ...clip,
          id: nextId++,
          name: `${clip.name} (2)`,
          sourceOffsetSamples: clip.sourceOffsetSamples + rel,
          timelineStartSamples: clip.timelineStartSamples + rel,
          durationSamples: rightDur,
          fadeInSamples: 0,
          fadeOutSamples: Math.min(clip.fadeOutSamples, rightDur)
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
    this.mutate(
      true,
      (p) => {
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
        return createdId !== null ? { ...p, nextClipId: nextId, tracks } : p;
      },
      {
        beforeEmit: () => {
          if (createdId !== null) this.selectedClipId = createdId;
        }
      }
    );
    return createdId;
  }

  public deleteClip(trackId: number, clipId: number): void {
    this.mutate(true, (p) => {
      const tr = p.tracks.find((t) => t.id === trackId);
      if (!tr || !tr.clips.some((c) => c.id === clipId)) return p;
      return {
        ...p,
        tracks: p.tracks.map((t) =>
          t.id === trackId ? { ...t, clips: t.clips.filter((c) => c.id !== clipId) } : t
        )
      };
    });
  }

  public setTransportSettings(
    patch: {
      tempoBpm?: number;
      musicalKey?: string;
      metronomeEnabled?: boolean;
      metronomeVolumeDb?: number;
      loopEnabled?: boolean;
      loopStartSamples?: number;
      loopEndSamples?: number;
      masterVolumeDb?: number;
      sampleRate?: number;
    },
    recordUndo = false
  ): void {
    this.mutate(recordUndo, (p) => ({ ...p, ...patch }));
  }

  public updateTrackEffects(trackId: number, effects: TrackEffectsParams, recordUndo = true): void {
    this.mutate(recordUndo, (p) => {
      if (!p.tracks.some((t) => t.id === trackId)) return p;
      return {
        ...p,
        tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, effects } : t))
      };
    });
  }

  public addTake(trackId: number, take: VocalTake): void {
    this.mutate(
      true,
      (p) => {
        if (!p.tracks.some((t) => t.id === trackId)) return p;
        return {
          ...p,
          tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, takes: [...t.takes, take] } : t))
        };
      },
      { syncEngine: false }
    );
  }

  public updateTake(trackId: number, takeId: string, patch: Partial<VocalTake>, recordUndo = true): void {
    this.mutate(
      recordUndo,
      (p) => {
        const tr = p.tracks.find((t) => t.id === trackId);
        if (!tr || !tr.takes.some((tk) => tk.id === takeId)) return p;
        return {
          ...p,
          tracks: p.tracks.map((t) =>
            t.id === trackId
              ? { ...t, takes: t.takes.map((tk) => (tk.id === takeId ? { ...tk, ...patch } : tk)) }
              : t
          )
        };
      },
      { syncEngine: false }
    );
  }

  /**
   * Builds a truly overlapping equal-power crossfaded comp on `trackId`.
   * Adjacent segments extend outward by half the crossfade duration (clamped to source audio bounds)
   * so equal-power sin/cos ramps sum cleanly with zero dip at edit boundaries.
   */
  public applyCompToTrack(trackId: number, segments: CompSegment[]): void {
    this.mutate(true, (p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (!track) return p;
      let nextClipId = p.nextClipId;
      const sr = p.sampleRate || 48000;

      const valid = [...segments]
        .filter((seg) => {
          if (!Number.isFinite(seg.startSample) || !Number.isFinite(seg.endSample)) return false;
          if (seg.endSample <= seg.startSample) return false;
          const tk = track.takes.find((t) => t.id === seg.takeId);
          if (!tk || tk.durationSamples <= 0) return false;
          const tkEnd = tk.startSample + tk.durationSamples;
          return seg.startSample < tkEnd && seg.endSample > tk.startSample;
        })
        .sort((a, b) => a.startSample - b.startSample);

      const compiledClips: AudioClip[] = [];
      for (let i = 0; i < valid.length; i++) {
        const seg = valid[i];
        const take = track.takes.find((tk) => tk.id === seg.takeId)!;
        const tkStart = Math.max(0, Math.round(take.startSample));
        const tkEnd = tkStart + Math.max(0, Math.round(take.durationSamples));

        const clampedStart = Math.max(tkStart, Math.round(seg.startSample));
        const clampedEnd = Math.min(tkEnd, Math.round(seg.endSample));
        if (clampedEnd <= clampedStart) continue;

        const safeXfadeMs = Number.isFinite(seg.crossfadeMs)
          ? Math.max(0, Math.min(250, seg.crossfadeMs))
          : 18;
        const wantXfade = Math.round((safeXfadeMs / 1000) * sr);
        const half = Math.floor(wantXfade / 2);

        const prevSeg = i > 0 ? valid[i - 1] : null;
        const nextSeg = i < valid.length - 1 ? valid[i + 1] : null;
        const touchesPrev = prevSeg !== null && Math.abs(clampedStart - Math.round(prevSeg.endSample)) <= half + 4;
        const touchesNext = nextSeg !== null && Math.abs(Math.round(nextSeg.startSample) - clampedEnd) <= half + 4;

        // Extend clip edges into available take handles to create true overlapping crossfades
        const extStart = touchesPrev ? Math.max(tkStart, clampedStart - half) : clampedStart;
        const extEnd = touchesNext ? Math.min(tkEnd, clampedEnd + half) : clampedEnd;
        const dur = extEnd - extStart;
        if (dur <= 0) continue;

        const maxFade = Math.floor(dur / 2);
        const fadeInSamples = touchesPrev
          ? Math.min(maxFade, wantXfade)
          : Math.min(maxFade, Math.min(wantXfade, 240));
        const fadeOutSamples = touchesNext
          ? Math.min(maxFade, wantXfade)
          : Math.min(maxFade, Math.min(wantXfade, 240));

        compiledClips.push({
          id: nextClipId++,
          name: `${take.name} (Comp)`,
          sourceId: take.sourceId,
          sourceOffsetSamples: extStart - tkStart,
          timelineStartSamples: extStart,
          durationSamples: dur,
          gainDb: 0,
          fadeInSamples,
          fadeOutSamples,
          fadeCurve: 'equal_power',
          muted: false
        });
      }

      return {
        ...p,
        nextClipId,
        tracks: p.tracks.map((t) =>
          t.id === trackId ? { ...t, compSegments: valid, clips: compiledClips } : t
        )
      };
    });
  }

  public clearCompSegments(trackId: number): void {
    this.mutate(
      true,
      (p) => {
        const tr = p.tracks.find((t) => t.id === trackId);
        if (!tr || tr.compSegments.length === 0) return p;
        return {
          ...p,
          tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, compSegments: [] } : t))
        };
      },
      { syncEngine: false }
    );
  }

  public updateLyrics(lyrics: LyricsData, recordUndo = true): void {
    this.mutate(recordUndo, (p) => ({ ...p, lyrics }), { syncEngine: false });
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
    this.mutate(recordUndo, (p) => {
      if (!p.tracks.some((t) => t.id === trackId)) return p;
      return {
        ...p,
        tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, ...sends } : t))
      };
    });
  }

  public setTrackAutomation(trackId: number, lane: AutomationLane, recordUndo = true): void {
    this.mutate(recordUndo, (p) => {
      if (!p.tracks.some((t) => t.id === trackId)) return p;
      return {
        ...p,
        tracks: p.tracks.map((t) => {
          if (t.id !== trackId) return t;
          const rest = t.automation.filter((a) => a.param !== lane.param);
          const sortedPts = [...lane.points].sort((a, b) => a.samplePos - b.samplePos);
          return {
            ...t,
            automation: sortedPts.length > 0 ? [...rest, { ...lane, points: sortedPts }] : rest
          };
        })
      };
    });
  }
}

export const projectStore = new ProjectStore();
