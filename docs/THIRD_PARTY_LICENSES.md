# Third-Party Licenses & Provenance

All integrated dependencies are verified before inclusion. Closed or incompatible licenses are never bundled without explicit compliance.

## 1. Native C++20 Audio Engine (`engine/`)

| Dependency | Version / Source | License | Commercial Use | Purpose |
| --- | --- | --- | --- | --- |
| `miniaudio` | v0.11.21 (`mackron/miniaudio`) | MIT-0 / Unlicense | Permitted | Cross-platform audio I/O (WASAPI Shared/Exclusive, DirectSound, CoreAudio, ALSA/JACK) & resampling |
| `dr_libs` (`dr_wav`) | Latest pinned (`mackron/dr_libs`) | MIT-0 / Unlicense | Permitted | 16/24/32-bit PCM & 32-bit float WAV decoding/encoding |
| `nlohmann/json` | v3.11.3 | MIT | Permitted | JSON-RPC control protocol parsing/serialization |
| `Catch2` | v3.7.1 (test-only) | BSL-1.0 | Permitted | Automated unit & DSP signal verification |
| Windows ASIO (optional future) | Steinberg ASIO SDK | Proprietary (requires separate SDK download by builder) | Conditional on Steinberg agreement | `vb-engine` discovers installed ASIO drivers via Registry only; proprietary SDK headers are **not** bundled |

## 2. Desktop Studio (`studio/`)

| Dependency | License | Commercial Use | Purpose |
| --- | --- | --- | --- |
| Electron | MIT | Permitted | Multi-window native desktop shell |
| React / React DOM 19 | MIT | Permitted | Declarative component UI |
| Vite / `electron-vite` | MIT | Permitted | Build & bundling |
| `lucide-react` | ISC | Permitted | Vector iconography |
| TypeScript | Apache-2.0 | Permitted | Static typing |
| Vitest / `@testing-library/react` (dev/test) | MIT | Permitted | Automated workspace & persistence tests |

## 3. Local AI Worker (`ai-worker/`)

| Dependency | License | Commercial Use | Purpose |
| --- | --- | --- | --- |
| Python 3.12 (CPython) | PSF License | Permitted | Isolated worker runtime |
| PyTorch (CUDA 12.x) | BSD-3-Clause | Permitted | GPU tensor inference on RTX 4090 / CPU fallback |
| FastAPI / Uvicorn / Pydantic | MIT / BSD-3-Clause | Permitted | Authenticated local HTTP API |
| `nvidia-ml-py` / `psutil` | BSD-3-Clause | Permitted | Real GPU (NVML) & CPU/RAM hardware telemetry |
| `soundfile` / `numpy` | BSD-3-Clause | Permitted | WAV I/O & signal validation |

## 4. Evaluated Open-Weight AI Music Models (Milestone A Catalog — Not Bundled)

Models are downloaded on demand by the user with explicit license disclosure prior to download or training:

| Model Family | Code License | Weight License | Commercial Note |
| --- | --- | --- | --- |
| `ACE-Step 1.5 XL` (`acestep-v15-xl-base/sft/turbo`) | MIT | MIT | Trained on curated licensed/royalty-free/synthetic data; commercial-friendly per official model card |
| `HeartMuLa-oss-3B` + `HeartCodec-oss` | Apache-2.0 | Apache-2.0 | Permissive code & weights; verify specific RL checkpoints before commercial distribution |
| `DiffRhythm` / `DiffRhythm 2` | Apache-2.0 | Apache-2.0 | Permissive Apache-2.0 open weights |
| `YuE` / `YuE2` | Apache-2.0 (code) | CC BY-NC 4.0 (selected base weights) | **Non-commercial restriction** on CC BY-NC weights — flagged in UI before use |
| `Seed-VC` | GPL-3.0 / Mixed (verify per checkpoint) | Varies per pretrained component | Inspect repo license before redistributing derived bundles |
| `BS-RoFormer` / `HTDemucs` | MIT | MIT | Permissive stem separation |
