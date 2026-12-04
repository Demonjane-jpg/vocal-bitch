# Vocal Bitch — Generative AI Capability Matrix (vs. Suno Dec 4, 2026)

> **Policy (`README.md` §72):** Classify every capability honestly using:
> `Fully implemented and validated` · `Implemented with documented limitations` · `Partially implemented` · `Experimental` · `Awaiting suitable models` · `Planned` · `Unsupported`.

| Capability | Suno Baseline (Dec 2026) | Vocal Bitch Status | Target Stage / Notes |
| --- | --- | --- | --- |
| Local Hardware & VRAM Telemetry (NVML / CPU) | Cloud-only | Fully implemented and validated | Stage 1 (`vb-ai-worker` real NVML `NVIDIA GeForce RTX 4090` + psutil verified via `pytest` & `verify-stage1-e2e.ps1`) |
| Model Discovery, License Gate & Storage Manager | N/A (closed cloud) | Partially implemented | Stage 1 catalog + SHA-256 + license metadata verified (`pytest` + `verify-stage1-e2e.ps1`); weight downloader in Stage 2 |
| Model Research & Local Benchmark Validation (Milestone A) | Proprietary cloud | Partially implemented | Stage 1 (`docs/AI_MODEL_COMPARISON.md`, `benchmarks/run_milestone_a.py` CUDA + live HF Hub check passed; weight downloads deferred to Stage 2) |
| Simple & Advanced Text-to-Song Generation | Suno v6 | Partially implemented | Stage 2 (`AiGenerateWidget`, `ModelManagerWidget`, `downloader.py`, `music_router.py` with license gate & honest uninstalled check; requires downloading local weights) |
| Full-Length & Extended Song Composition (4–8+ min) | Suno v6 | Planned | Stage 4 (Milestone D) |
| AI Lyric Generation & Melody-Aware Writing | Suno v6 | Partially implemented | Stage 2 (`LyricsWidget` + `lyric_tools.py` syllable/tag/repetition/rhyme tools verified; local LLM prose generator Stage 3–5) |
| Personalized Singing Voice from Short Samples (10–30s) | Custom Voices | Planned | Stage 3 (Milestone C — Seed-VC / SoulX-Singer-SVC + RVC/LoRA) |
| Personalized Extreme / Harsh / Metal Vocals | Partial | Planned | Stage 3 (Milestone C) |
| Synthetic Vocalist Library & Persistent Personas | Custom Voices | Planned | Stage 3–5 (Milestone C/E) |
| Vocal Snippet / Humming / Spoken Idea to Song | Audio Input | Planned | Stage 3–4 (Milestone C/D) |
| Generative Accompaniment & Instrumental/Vocal Overdubs | Suno Studio 2.0 | Planned | Stage 4 (Milestone D) |
| Song Extension, Continuation & Section Inpainting | Suno Studio 2.0 | Planned | Stage 4 (Milestone D) |
| Covers, Remixes & Multi-Reference Mashups | Suno v6 / Studio 2.0 | Planned | Stage 4 (Milestone D) |
| Native & Extracted Multitrack Stems | Suno Studio 2.0 | Planned | Stage 4 (Milestone D — BS-RoFormer / Mel-Band RoFormer / native stems) |
| Custom Artist Model LoRA Fine-Tuning | Custom Models | Planned | Stage 5 (Milestone E) |
| Conversational AI Producer (Validated DAW + Gen Actions) | Studio Assistant | Planned | Stage 5 (Milestone E) |
| AI Sound, Loop & Sample Generation | Sounds | Planned | Stage 6 (Milestone F) |
| AI Speech & Spoken Performance | Speech | Planned | Stage 6 (Milestone F) |
| Generative MIDI & Audio-to-MIDI | Studio 2.0 MIDI | Planned | Stage 6 (Milestone F) |
| Multimodal & Optional Lyric/Music Video Visuals | Suno Visuals | Planned | Stage 6 (Milestone F) |
