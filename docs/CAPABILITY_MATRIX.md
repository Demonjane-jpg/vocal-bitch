# Vocal Bitch — Generative AI Capability Matrix (vs. Suno Dec 4, 2026)

> **Policy (`README.md` §72):** Classify every capability honestly using:
> `Fully implemented and validated` · `Implemented with documented limitations` · `Partially implemented` · `Experimental` · `Awaiting suitable models` · `Planned` · `Unsupported`.

| Capability | Suno Baseline (Dec 2026) | Vocal Bitch Status | Target Stage / Notes |
| --- | --- | --- | --- |
| Local Hardware & VRAM Telemetry (NVML / CPU) | Cloud-only | Fully implemented and validated | Stage 1 (`vb-ai-worker` real NVML `NVIDIA GeForce RTX 4090` + psutil verified via `pytest` & `verify-stage1-e2e.ps1`) |
| Model Discovery, License Gate & Storage Manager | N/A (closed cloud) | Fully implemented and validated | Catalog + SHA-256 + license metadata + explicit per-model non-commercial consent gate + Hugging Face snapshot downloader & job cancellation verified (`pytest` `22/22` & E2E) |
| Model Research & Local Benchmark Validation (Milestone A) | Proprietary cloud | Partially implemented | Stage 1 (`docs/AI_MODEL_COMPARISON.md`, `benchmarks/run_milestone_a.py` CUDA + live HF Hub check passed; weight downloads deferred to Stage 2) |
| Simple & Advanced Text-to-Song Generation | Suno v6 | Partially implemented | Stage 2 (`AiGenerateWidget`, `ModelManagerWidget`, `downloader.py`, `music_router.py` with license gate & honest uninstalled check; requires downloading local weights) |
| Full-Length & Extended Song Composition (4–8+ min) | Suno v6 | Partially implemented | Stage 4 / Milestone D (`AiRemixStudioWidget`, `submit_song_extension`, `POST /generate/extend` append/prepend up to 300s per hop w/ honest local weight & license gates verified in `pytest` & E2E; iterative multi-minute inference awaits downloaded weights) |
| AI Lyric Generation & Melody-Aware Writing | Suno v6 | Partially implemented | Stage 2 (`LyricsWidget` + `lyric_tools.py` syllable/tag/repetition/rhyme tools verified; local LLM prose generator Stage 3–5) |
| Personalized Singing Voice from Short Samples (10–30s) | Custom Voices | Partially implemented | Stage 3 (`VoiceProfileManager` w/ consent gate, real `soundfile`/`numpy` F0/SNR acoustic analyzer, `VoiceProfileWidget`, `seed-vc-singing` model catalog entry); neural inference runtime Stage 4/6 |
| Personalized Extreme / Harsh / Metal Vocals | Partial | Partially implemented | Stage 3 (`metal_harsh` profile variant & extreme/fry/false-cord synthetic characters verified; neural inference Stage 4/6) |
| Synthetic Vocalist Library & Persistent Personas | Custom Voices | Implemented with documented limitations | Stage 3 (12 clean + extreme characters & consent-gated persistent local JSON personas verified in `pytest` & E2E; neural Seed-VC conversion awaits model weights) |
| Vocal Snippet / Humming / Spoken Idea to Song | Audio Input | Planned | Stage 3–4 (Milestone C/D) |
| Generative Accompaniment & Instrumental/Vocal Overdubs | Suno Studio 2.0 | Planned | Stage 4 (Milestone D) |
| Song Extension, Continuation & Section Inpainting | Suno Studio 2.0 | Partially implemented | Stage 4 (`AiRemixStudioWidget`, `submit_song_extension`, `submit_section_inpaint`, `/generate/extend`, `/generate/inpaint` w/ honest weight & license gates verified in `pytest` & E2E) |
| Covers, Remixes & Multi-Reference Mashups | Suno v6 / Studio 2.0 | Partially implemented | Stage 4 (`submit_cover_remix`, `/generate/cover`, `MasteringWidget` Reference A/B audition verified) |
| Native & Extracted Multitrack Stems | Suno Studio 2.0 | Implemented with documented limitations | Stage 4 (`stem_separator.py` local offline `dsp_fast` 4-stem WAV separator & `StemSeparatorWidget` track loader verified; neural `bs_roformer` awaits weight download + `audio-separator`) |
| Custom Artist Model LoRA Fine-Tuning | Custom Models | Partially implemented | Stage 5 (`LoraManager` w/ mandatory rights attestation HTTP 403, SHA-256 WAV dataset auditor, `LoraStudioWidget`, honest base-model weight & trainer package gates verified) |
| Conversational AI Producer (Validated DAW + Gen Actions) | Studio Assistant | Implemented with documented limitations | Stage 5 (`ProducerAgent` + `AiProducerWidget` executing undoable preset/tempo/key/track/widget/diagnostics actions verified; rule/NLP planner works offline, optional local LLM hookable later) |
| AI Sound, Loop & Sample Generation | Sounds | Implemented with documented limitations | Stage 6 (`sound_and_speech.py` real `procedural_dsp` drum loops/sub-drops/risers/drones/vinyl + `SoundSpeechWidget`; optional `neural` SFX weights gated honestly) |
| AI Speech & Spoken Performance | Speech | Implemented with documented limitations | Stage 6 (`synthesize_speech` offline Windows `System.Speech` WAV synthesis + `SoundSpeechWidget`; optional `neural` TTS weights gated honestly) |
| Generative MIDI & Audio-to-MIDI | Studio 2.0 MIDI | Fully implemented and validated | Stage 6 (`MidiEngine` C++ Audio-to-MIDI YIN transcription, SMF Format 0 `.mid` export, polyphonic piano/pad/bass/pluck synth + `MidiStudioWidget` verified via Catch2 `33/33` & E2E) |
| Multimodal & Optional Lyric/Music Video Visuals | Suno Visuals | Implemented with documented limitations | Stage 6 (`build_lyric_visual_timeline` 10 Hz RMS/brightness/lyric frames + `LyricVisualsWidget` HTML5 canvas visualizer + PNG cover export) |
