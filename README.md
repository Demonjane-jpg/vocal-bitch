# Vocal Bitch

**Record naturally. Edit precisely. Enhance intelligently. Produce professionally.**

Vocal Bitch is a standalone, local-first, singer-first desktop music production workstation for Windows 10/11 (architected for future Linux and macOS support). It unifies:

1. **Low-Latency Multitrack Vocal DAW (`vb-engine`, C++20)** — lock-free real-time audio processing, WASAPI Exclusive/Shared & DirectSound (with ASIO driver discovery & pluggable backend interface), crash-safe disk-streaming WAV recording, non-destructive editing, multi-resolution waveform peak caching, and sample-accurate offline bounce.
2. **Dynamic Modular Workspace & Theme Engine (`vb-studio`, Electron + React 19 + TypeScript)** — true nested split/tab docking, intelligent automatic reflow, internal widget maximization, minimize shelf, internal floating, genuine native multi-monitor OS windows with disconnect recovery, strictly isolated Project vs Layout undo/redo, and a live-switchable Theme Engine led by **Iridescent Glass**.
3. **Local Generative AI Worker (`vb-ai-worker`, Python 3.12 + PyTorch/CUDA)** — isolated local inference & hardware telemetry service (NVML RTX 4090 / CPU fallback), license-verified model catalog, and Milestone A benchmark suite.

---

## Architecture Overview

Vocal Bitch strictly separates four domains across three decoupled local processes:

- **`vb-engine` (`engine/`)**: Native C++20 daemon running at Windows `Pro Audio` MMCSS priority. Zero heap allocations, zero mutexes, and zero disk/IPC I/O on the real-time audio callback.
- **`vb-studio` (`studio/`)**: Desktop UI and project/workspace persistence coordinator. Closing, moving, resizing, detaching, or re-theming any widget never interrupts playback or destroys underlying audio processors.
- **`vb-ai-worker` (`ai-worker/`)**: Isolated Python 3.12 + CUDA service for AI model management and local generation.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for IPC schemas, threading contracts, and state models.

---

## Build & Test Instructions (Windows 11 x64)

### Prerequisites
- Visual Studio 2022 or Visual Studio 18 Community (Desktop C++ workload with MSVC, CMake, Ninja)
- Node.js 22+ and `pnpm`
- Python 3.12 (x64) and `uv`

### 1. Build & Test the C++20 Audio Engine (`vb-engine`)
```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-engine.ps1 -Config Release -Test
```

### 2. Test & Build the Desktop Studio (`vb-studio`)
```powershell
cd studio
pnpm install
pnpm test
pnpm typecheck
pnpm build
```
To launch the desktop app in development mode (after building `vb-engine`):
```powershell
pnpm dev
```

### 3. Setup & Test the Local AI Worker (`vb-ai-worker`)
```powershell
cd ai-worker
uv sync
uv run pytest
```

### 4. End-to-End Integration Check
```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify-stage1-e2e.ps1
```

---

## Project Documentation
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System design, IPC contracts, threading rules, file formats
- [`docs/FEATURE_STATUS.md`](docs/FEATURE_STATUS.md) — Honest implementation status across all specification sections
- [`docs/CAPABILITY_MATRIX.md`](docs/CAPABILITY_MATRIX.md) — Generative AI capabilities vs Suno (Dec 2026 baseline)
- [`docs/AI_MODEL_COMPARISON.md`](docs/AI_MODEL_COMPARISON.md) — Milestone A model research, license audit & RTX 4090 benchmarks
- [`docs/THIRD_PARTY_LICENSES.md`](docs/THIRD_PARTY_LICENSES.md) — Third-party dependency license inventory
