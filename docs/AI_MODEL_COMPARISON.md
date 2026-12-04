# Vocal Bitch — Milestone A: AI Music Model Research & Selection Report

> **Evaluation Date:** December 4, 2026  
> **Target Development Workstation:** Windows 11 x64 · Intel Core i9-14900KF · 64 GB DDR5 RAM · NVIDIA GeForce RTX 4090 (24 GB VRAM)  
> **Policy (`README.md` §45 & §68–69):** Prioritize human-sounding vocals, realistic instrumentation, commercial/local usability, and honest limitation disclosure. Never treat developer benchmarks as conclusive without local verification.

---

## 1. Candidate Evaluation Matrix (December 2026 Open-Weight Landscape)

### A. Full-Song & Backing-Track Foundation Models

| Model | Architecture | Code / Weight License | Commercial Use | VRAM Target (RTX 4090 24 GB) | Key Capabilities | Primary Trade-offs / Notes |
| --- | --- | --- | --- | --- | --- | --- |
| **ACE-Step 1.5 XL** (`acestep-v15-xl-base`, `-sft`, `-turbo`) | Hybrid LM Planner + 4B DiT Decoder | **MIT / MIT** | Yes (curated licensed, royalty-free & synthetic data per official card) | 12–24 GB (fits natively on 24 GB RTX 4090; <4 GB on base non-XL) | Text-to-song up to ~10 min, 50+ languages, cover gen, repainting/inpainting, stem lego workflows, lightweight LoRA personalization | Strongest licensing + controllability fit for Milestone B & D; XL 4B variant recommended on RTX 4090, non-XL fallback for lower-VRAM users |
| **HeartMuLa (`HeartMuLa-oss-3B` + `HeartCodec`)** | 3B Song LLM + 12.5 Hz Music Codec | **Apache-2.0 / Apache-2.0** | Yes (verify specific RL checkpoints) | 12–24 GB | Full songs (~6 min) with structured lyrics (`[Verse]`, `[Chorus]`), reference audio, section style control; includes `HeartTranscriptor` & `HeartCLAP` | Autoregressive token generation is slower than DiT flow matching; strong lyric-structure adherence |
| **DiffRhythm 2** | Latent Diffusion / Block Flow Matching | **Apache-2.0 / Apache-2.0** | Yes | 8–16 GB | Fast full-song (~4.5 min) parallel vocal + accompaniment synthesis, instrumental mode | Fast iteration speed; earlier variants required careful mixing consistency checks |
| **YuE / YuE2** | Autoregressive Transformer | Apache-2.0 (code) / **CC BY-NC 4.0** (selected base weights) | **Restricted (Non-Commercial defaults)** | 16–24 GB | Deep lyric comprehension and long-form song progression | CC BY-NC weight license blocks commercial distribution by default — kept flagged in `ModelManager` |
| **LeVo** | LeLM + Music Codec + DPO | Research Open-Weights | Verify per release | 16–24 GB | Mixed-token + dual-track prediction with DPO preference alignment for tight vocal-accompaniment blend | More complex academic inference setup |

### B. Personalized Singing Voice Conversion & Synthesis (Milestone C Priority)

| Model | Approach | License Note | Strengths | Limitations to Watch |
| --- | --- | --- | --- | --- |
| **Seed-VC** | Whisper content + CAMPPlus timbre + DiT flow matching + BigVGAN + RMVPE F0 | **GPL-3.0** codebase (isolation / license check required) | True zero-shot singing voice conversion from 10–30s reference clip; real-time mode available | GPL-3.0 requires strict process/license boundary or alternative Apache/MIT implementation before proprietary bundling; test harsh/scream F0 stability |
| **SoulX-Singer / SoulX-Singer-SVC** | Large-scale SVS & transcription-free SVC | Open-source research | Strong cross-lingual timbre & style separation | Needs local Windows verification & harsh-vocal acoustic testing |
| **RVC v2 / Custom LoRA** | Retrieval-based VC / fine-tuned adapter | MIT/Apache community variants | High crispness on trained voices | **Not zero-shot** (requires 10+ min clean audio & training); complement to Seed-VC for "pro voice profile" mode |

### C. Stem Separation & Isolation

| Model | License | Purpose | Known Limitation |
| --- | --- | --- | --- |
| **BS-RoFormer / Mel-Band RoFormer** | **MIT** | High-SDR vocal/instrumental & multi-stem separation | Separation is imperfect; subtle phase/bleed artifacts can remain |
| **HTDemucs** | **MIT** | 4/6-stem separation (vocals, drums, bass, guitar, piano, other) | Guitar/piano separation less crisp than dedicated vocal models |

---

## 2. Recommended Multi-Model Architecture for Vocal Bitch

1. **Primary Song Generation Engine (Milestone B):** **ACE-Step 1.5 XL** (`acestep-v15-xl-sft` for maximum quality, `acestep-v15-xl-turbo` for 8-step fast previews; non-XL fallback for <12 GB GPUs) under **MIT license**, paired optionally with **HeartMuLa-oss-3B** (**Apache 2.0**) and **DiffRhythm 2** (**Apache 2.0**) through the capability-based backend router.
2. **Primary Stem Separation Engine:** **BS-RoFormer** (**MIT**) + **HTDemucs** (**MIT**).
3. **Personalized Singing Voice Research Target (Milestone C):** Evaluate **SoulX-Singer-SVC** vs **Seed-VC** (process-isolated if GPL-3.0) specifically against **clean singing, belting, raspy singing, fry screams, and false-cord screams** before committing to production integration.

---

## 3. Local RTX 4090 Verification Results

Verified via `ai-worker/benchmarks/run_milestone_a.py` (`ai-worker/benchmarks/milestone_a_report.json`):

- **Hardware Probed:** `NVIDIA GeForce RTX 4090` (`24564.0 MiB` VRAM, NVML temp `35.0°C`), `32` logical CPU cores, `63.79 GiB` RAM, PyTorch `2.6.0+cu124` (`CUDA 12.4`).
- **CUDA Sanity Check:** `2048×2048` `bfloat16` matmul executed in `187.62 ms` (`32.12 MiB` peak CUDA allocation).
- **Live Hugging Face Hub Verification:**
  - `ACE-Step/acestep-v15-xl-turbo` — Reachable (`hf_card_license: mit`, `11,599` recent downloads, `238` likes, `installed_locally: false`)
  - `ACE-Step/acestep-v15-xl-sft` — Reachable (`hf_card_license: mit`, `11,365` recent downloads, `110` likes, `installed_locally: false`)
  - `HeartMuLa/HeartMuLa-oss-3B` — Reachable (`hf_card_license: apache-2.0`, `981` recent downloads, `262` likes, `installed_locally: false`)
  - `ASLP-lab/DiffRhythm2` — Reachable (`hf_card_license: apache-2.0`, `1,199` recent downloads, `55` likes, `installed_locally: false`)
  - `m-a-p/YuE-s1-7B-anneal-en-cot` — Reachable (`hf_card_license: apache-2.0` on card metadata; verify per-checkpoint NC terms before commercial distribution)
  - Note: `Plachtaa/Seed-VC` and `ZFTurbo/Music-Source-Separation-Training` returned HF 401/Not Found because those are GitHub repository paths rather than Hugging Face model repo IDs; HF weight repo IDs will be mapped explicitly in Stage 2/3 before download.
- **Audio Generation Status:** Full multi-gigabyte weight downloads and comparative audio listening benchmarks (`--run-inference`) are staged for Milestone B once the user initiates model download into `%LOCALAPPDATA%\VocalBitch\models`.
