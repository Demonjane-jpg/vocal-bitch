# Vocal Bitch — System Architecture

## 1. Three-Process Decoupled Topology

Vocal Bitch isolates presentation, real-time audio DSP, and heavy AI inference into three dedicated local processes communicating over authenticated loopback channels:

1. **`vb-engine` (C++20 Native Daemon)**
   - Owns hardware audio streams (`WASAPI Shared`, `WASAPI Exclusive`, `DirectSound`, and pluggable `ASIO` driver discovery), real-time mixing, monitoring, crash-safe WAV recording, `.vbpeaks` waveform cache generation, and offline WAV export.
   - Binds an authenticated loopback TCP JSON-RPC server (`127.0.0.1:0`) with a per-session 256-bit random token generated via Windows CNG (`BCryptGenRandom`).
   - Emits startup readiness on stdout: `{"ready":true,"port":<port>,"token":"<hex>","version":"0.1.0"}`.
   - Exposes `telemetry.get` (polled/streamed at 60 Hz by `vb-studio` Main) for playhead position, track/master peak & RMS meters, live input waveform slices, buffer latency, CPU load, and XRun counts.

2. **`vb-studio` (Electron + React 19 + TypeScript)**
   - **Main Process**: Supervises `vb-engine` and (optionally) `vb-ai-worker`; owns authoritative `.vbproj` atomic storage, autosave, crash recovery (`.session.lock`), `.vbworkspace.json` / `.vbtheme.json` storage, and native OS multi-window + monitor-disconnect recovery (`BrowserWindow` + Electron `screen`).
   - **Renderer Windows**: Every main window, secondary workspace window, and popped-out widget window shares the exact same authoritative `ProjectState` and `ThemeState` synchronized through the Main Process. No second audio engine is ever created.

3. **`vb-ai-worker` (Python 3.12 + PyTorch CUDA Daemon)**
   - Runs as an independent FastAPI/Uvicorn local loopback daemon (`127.0.0.1:0`) with per-session Bearer token authentication.
   - Provides real NVML GPU / `psutil` CPU & RAM telemetry, license-gated model management (`%LOCALAPPDATA%\VocalBitch\models` by default, configurable via `VB_MODELS_DIR`), and an async job queue.
   - Completely isolated from `vb-engine` so AI model loading or inference cannot block or stall real-time audio callbacks.

---

## 2. Real-Time Audio Threading Contract (`vb-engine`)

The real-time audio callback executes at Windows MMCSS `"Pro Audio"` priority and strictly obeys:
- **Zero heap allocations** (`malloc`/`new`/`std::vector` resizing forbidden).
- **Zero mutexes or blocking locks**.
- **Zero disk I/O, logging, or IPC syscalls**.

### Lock-Free Graph Updates (Triple-Slot Epoch Handoff)
- The control thread constructs a complete immutable `EngineSnapshot` (tracks, clips, routing, gain/pan, loop bounds, source buffer references).
- `AudioEngine` publishes the new `EngineSnapshot*` into an atomic active pointer while reading an atomic callback epoch counter (`rtEpoch`).
- Old snapshots are retired to a control-thread reclamation queue tagged with the publish epoch and are only freed once `rtEpoch` has strictly advanced past that tag — guaranteeing the real-time thread never touches a freed pointer and never executes `shared_ptr` refcount destruction.

### Crash-Safe Disk Streaming
- Audio input samples are pushed from the real-time callback into a power-of-two lock-free `SpscRingBuffer` (`std::atomic<size_t>` acquire/release).
- A dedicated writer thread drains frames to a 24-bit or 32-bit float WAV file and flushes + updates the RIFF/data chunk sizes every ~500 ms so unexpected crashes preserve recorded audio up to the last flush.

---

## 3. State Separation & Dual Undo/Redo (`vb-studio`)

| State Domain | Owner | Undo Stack | Persistence |
| --- | --- | --- | --- |
| **Project State** | `projectStore.ts` + `projectStorage.ts` | Project Undo/Redo (`Ctrl+Z` / `Ctrl+Y`) | `<ProjectDir>/project.json` + `audio/originals/` + `backups/` |
| **Workspace State** | `workspaceStore.ts` + `workspaceStorage.ts` | Layout Undo/Redo (`Ctrl+Alt+Z` / `Ctrl+Alt+Y`) | `%APPDATA%/VocalBitch/workspaces/*.vbworkspace.json` |
| **App Preferences & Themes** | `workspaceStore.ts` + `theme/` | Theme property reset | `%APPDATA%/VocalBitch/themes/*.vbtheme.json` |

Closing, minimizing, moving, maximizing, or popping out a widget modifies **only** Workspace State. `ProjectStore` and `vb-engine` remain untouched.

---

## 4. `.vbproj` Project Directory Layout

```text
MySong.vbproj/
├── project.json          # Versioned JSON manifest (tracks, non-destructive clips, metadata)
├── .session.lock         # Created on open, removed on clean close (crash recovery trigger)
├── audio/
│   ├── originals/        # Immutable recorded takes (never overwritten)
│   └── imports/          # Imported backing tracks / audio assets
├── cache/
│   └── peaks/            # Multi-resolution .vbpeaks binary waveform caches
└── backups/              # Rotating timestamped project.json snapshots
```

### Non-Destructive Clip Model
Every `AudioClip` stores `{ id, sourceId, sourceOffsetSamples, timelineStartSamples, durationSamples, gainDb, fadeInSamples, fadeOutSamples, fadeCurve, muted }`. Splitting, trimming, moving, fading, or adjusting clip gain mutates only clip metadata and triggers an atomic `EngineSnapshot` update.

---

## 5. `.vbworkspace.json` Layout Tree Schema

```typescript
type DockNode =
  | { kind: 'split'; id: string; orientation: 'horizontal' | 'vertical'; sizes: number[]; children: DockNode[] }
  | { kind: 'tabs'; id: string; activeWidgetId: string; tabs: WidgetLeafNode[] }
  | WidgetLeafNode;
```

- `sizes` are normalized proportions summing to `1.0`, adapting automatically across 720p, 1080p, 1440p, 4K, and ultrawide displays.
- Removing or moving a widget eliminates dead space proportionally across sibling branches while respecting `minWidth`/`minHeight` constraints.
- Internal maximization snapshots the pre-maximize `DockNode` tree and restores exact proportions on exit.
