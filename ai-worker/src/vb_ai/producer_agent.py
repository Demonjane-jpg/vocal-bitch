"""Local Conversational AI Producer & Lyricist powered by local Qwen2.5-3B-Instruct (GPU/CPU) + validated DAW planner."""

from __future__ import annotations

from collections import deque
import copy
import gc
import math
from pathlib import Path
import re
import threading
from typing import Any, Deque, Dict, List, Optional, Tuple

from .backends.lyric_tools import analyze_lyrics
from .model_manager import ModelManager

LLM_MODEL_ID = "qwen25-3b-instruct"

_LLM_LOCK = threading.Lock()
_CACHED_LLM: Dict[str, Any] = {"path": None, "tokenizer": None, "model": None, "device": None}


def release_llm_cache() -> None:
    """Unload cached local LLM from GPU VRAM when ACE-Step needs memory."""
    with _LLM_LOCK:
        _CACHED_LLM["path"] = None
        _CACHED_LLM["tokenizer"] = None
        _CACHED_LLM["model"] = None
        _CACHED_LLM["device"] = None
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
    gc.collect()


def _load_qwen_llm(model_dir: Path):
    """Lazily load Qwen2.5-3B-Instruct in bfloat16 on CUDA (or float32 CPU fallback)."""
    try:
        from .backends.music_router import release_music_pipelines

        release_music_pipelines()
    except Exception:
        pass

    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    key = str(model_dir.resolve())
    with _LLM_LOCK:
        if _CACHED_LLM["path"] == key and _CACHED_LLM["model"] is not None:
            return _CACHED_LLM["tokenizer"], _CACHED_LLM["model"], _CACHED_LLM["device"]

        _CACHED_LLM["path"] = None
        _CACHED_LLM["tokenizer"] = None
        _CACHED_LLM["model"] = None
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        gc.collect()

        use_cuda = torch.cuda.is_available()
        dtype = torch.bfloat16 if use_cuda else torch.float32
        tok = AutoTokenizer.from_pretrained(key, local_files_only=True)
        mdl = AutoModelForCausalLM.from_pretrained(
            key,
            dtype=dtype,
            local_files_only=True,
        )
        dev = "cuda" if use_cuda else "cpu"
        mdl = mdl.to(dev).eval()
        _CACHED_LLM["path"] = key
        _CACHED_LLM["tokenizer"] = tok
        _CACHED_LLM["model"] = mdl
        _CACHED_LLM["device"] = dev
        return tok, mdl, dev


def _generate_with_qwen(
    model_dir: Path,
    messages: List[Dict[str, str]],
    max_new_tokens: int = 380,
    temperature: float = 0.72,
) -> str:
    import torch

    tok, mdl, dev = _load_qwen_llm(model_dir)
    prompt_text = tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = tok([prompt_text], return_tensors="pt").to(dev)
    in_len = int(inputs["input_ids"].shape[1])
    with torch.inference_mode():
        gen_ids = mdl.generate(
            **inputs,
            max_new_tokens=max(32, min(900, int(max_new_tokens))),
            do_sample=temperature > 0.05,
            temperature=max(0.1, float(temperature)),
            top_p=0.9,
            repetition_penalty=1.08,
            pad_token_id=tok.eos_token_id,
        )
    new_tokens = gen_ids[0, in_len:]
    return tok.decode(new_tokens, skip_special_tokens=True).strip()


def _compile_kw(kw: str) -> re.Pattern[str]:
    prefix = r"\b" if kw[0].isalnum() else r"(?<!\w)"
    suffix = r"\b" if kw[-1].isalnum() else r"(?!\w)"
    return re.compile(prefix + re.escape(kw) + suffix, flags=re.IGNORECASE)


_VOCAL_PRESET_RULES: List[Tuple[str, re.Pattern[str], str, str]] = [
    (kw, _compile_kw(kw), pid, label)
    for kw, pid, label in [
        ("metal", "metal", "Apply Metal (Clean & Harsh) Vocal Preset"),
        ("scream", "metal", "Apply Metal (Clean & Harsh) Vocal Preset"),
        ("harsh", "metal", "Apply Metal (Clean & Harsh) Vocal Preset"),
        ("goth", "gothic", "Apply Gothic Cathedral Vocal Preset"),
        ("gothic", "gothic", "Apply Gothic Cathedral Vocal Preset"),
        ("dark pop", "dark_pop", "Apply Dark Pop Vocal Preset"),
        ("pop", "pop_radio", "Apply Pop (Radio-Ready) Vocal Preset"),
        ("radio", "pop_radio", "Apply Pop (Radio-Ready) Vocal Preset"),
        ("rock", "rock", "Apply Rock Vocal Preset"),
        ("rap", "hip_hop_rap", "Apply Hip-Hop / Rap Vocal Preset"),
        ("hip-hop", "hip_hop_rap", "Apply Hip-Hop / Rap Vocal Preset"),
        ("hip hop", "hip_hop_rap", "Apply Hip-Hop / Rap Vocal Preset"),
        ("r&b", "rnb", "Apply R&B Silky Vocal Preset"),
        ("rnb", "rnb", "Apply R&B Silky Vocal Preset"),
        ("intimate", "intimate", "Apply Intimate Close-Mic Preset"),
        ("whisper", "intimate", "Apply Intimate Close-Mic Preset"),
        ("ethereal", "ambient", "Apply Ambient / Ethereal Vocal Preset"),
        ("dream", "airy_dreamy", "Apply Airy & Dreamy Vocal Preset"),
        ("dreamy", "airy_dreamy", "Apply Airy & Dreamy Vocal Preset"),
        ("indie", "indie", "Apply Indie Warm Tape Vocal Preset"),
        ("acoustic", "acoustic", "Apply Natural Acoustic Vocal Preset"),
        ("jazz", "jazz", "Apply Jazz Smooth Vocal Preset"),
        ("vintage", "warm_vintage", "Apply Warm Vintage Vocal Preset"),
        ("clean", "clean_studio", "Apply Clean Studio Vocal Preset"),
    ]
]

_MASTERING_PRESET_RULES: List[Tuple[str, re.Pattern[str], str, str]] = [
    (kw, _compile_kw(kw), mid, label)
    for kw, mid, label in [
        ("streaming", "streaming_balanced", "Apply Streaming Balanced (-14 LUFS) Master"),
        ("spotify", "streaming_balanced", "Apply Streaming Balanced (-14 LUFS) Master"),
        ("warm", "warm_bright", "Apply Warm & Airy Master Preset"),
        ("airy", "warm_bright", "Apply Warm & Airy Master Preset"),
        ("punch", "punchy_modern", "Apply Punchy Modern Pop/Rock Master"),
        ("punchy", "punchy_modern", "Apply Punchy Modern Pop/Rock Master"),
        ("club", "club_loud", "Apply Club & Electronic Loud Master"),
        ("loud", "club_loud", "Apply Club & Electronic Loud Master"),
        ("acoustic", "acoustic_gentle", "Apply Acoustic & Dynamic Master Preset"),
    ]
]

_RE_MASTER_TRIGGER = re.compile(r"\b(?:master|mastering|loud|loudness|lufs|streaming|spotify)\b", re.IGNORECASE)
_RE_HARMONY_TRIGGER = re.compile(r"\b(?:harmony|harmonies|choir|doubler|vocal double|doubles)\b", re.IGNORECASE)
_RE_PITCH_TRIGGER = re.compile(r"\b(?:pitch|tune|tuning|autotune|auto-tune|vibrato|flat|sharp)\b", re.IGNORECASE)
_RE_STEM_TRIGGER = re.compile(r"\b(?:stem|stems|separate|separation|isolate|karaoke)\b", re.IGNORECASE)
_RE_DIAG_TRIGGER = re.compile(r"\b(?:hum|noise|clipping|clipped|analyze|analyse|analysis|diagnostics|mix check)\b", re.IGNORECASE)
_RE_WARMUP_TRIGGER = re.compile(r"\b(?:warm[\s-]?ups?|practice)\b", re.IGNORECASE)
_RE_LYRIC_TRIGGER = re.compile(r"\b(?:lyric|lyrics|verse|chorus|bridge|write a song|songwrite|hook)\b", re.IGNORECASE)
_RE_ENHANCE_TRIGGER = re.compile(
    r"\b(?:muffled|muddy|quiet|low volume|boomy|headset|fix my vocal|enhance|restore|bad mic|too soft|tinny|harsh mic)\b",
    re.IGNORECASE,
)


def _safe_bpm(raw: Any, default: float = 120.0) -> float:
    if raw is None or isinstance(raw, bool):
        return default
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(val):
        return default
    return max(40.0, min(240.0, val))


def _safe_key(raw: Any, default: str = "C Minor") -> str:
    if not isinstance(raw, str):
        return default
    cleaned = raw.strip()
    return cleaned if cleaned else default


def _fmt_bpm(bpm: float) -> str:
    return f"{round(bpm, 2):g}"


def _extract_lyrics_block(text: str) -> Optional[str]:
    """Pull a structured [Verse]/[Chorus] block from an LLM response if present."""
    if not text:
        return None
    m = re.search(r"(\[(?:Intro|Verse|Pre-Chorus|Chorus|Hook|Bridge|Outro)[^\]]*\][\s\S]+)", text, flags=re.IGNORECASE)
    if not m:
        return None
    block = m.group(1).strip()
    # Strip trailing markdown fence if wrapped
    block = re.sub(r"```\s*$", "", block).strip()
    return block if len(block.splitlines()) >= 3 else None


class ProducerAgent:
    """Local producer assistant combining optional Qwen2.5-3B-Instruct LLM with validated DAW action planning."""

    def __init__(self, max_history: int = 200, model_manager: Optional[ModelManager] = None) -> None:
        cap = max(2, int(max_history))
        if cap % 2 == 1:
            cap += 1
        self._history: Deque[Dict[str, Any]] = deque(maxlen=cap)
        self._lock = threading.Lock()
        self._mgr = model_manager

    def llm_available(self) -> bool:
        return bool(self._mgr is not None and self._mgr.is_installed(LLM_MODEL_ID))

    def get_status(self) -> Dict[str, Any]:
        avail = self.llm_available()
        return {
            "engine": LLM_MODEL_ID if avail else "rule_planner",
            "llm_installed": avail,
            "model_id": LLM_MODEL_ID,
            "loaded_in_memory": _CACHED_LLM["model"] is not None,
            "device": _CACHED_LLM["device"],
        }

    def get_history(self) -> List[Dict[str, Any]]:
        with self._lock:
            return copy.deepcopy(list(self._history))

    def clear_history(self) -> None:
        with self._lock:
            self._history.clear()

    def generate_lyrics(
        self,
        topic: str,
        genre: str = "Modern Pop",
        mood: str = "emotional, anthemic",
        tempo_bpm: float = 120.0,
        musical_key: str = "A Minor",
        structure: str = "Verse 1, Pre-Chorus, Chorus, Verse 2, Chorus, Bridge, Final Chorus",
        existing_lyrics: str = "",
    ) -> Dict[str, Any]:
        clean_topic = (topic or "").strip()
        if not clean_topic:
            raise ValueError("Lyric topic or prompt cannot be empty.")
        bpm = _safe_bpm(tempo_bpm, 120.0)
        key = _safe_key(musical_key, "A Minor")
        clean_genre = (genre or "Modern Pop").strip()
        clean_mood = (mood or "expressive").strip()

        if self.llm_available() and self._mgr is not None:
            entry = self._mgr.get_entry(LLM_MODEL_ID)
            model_dir = self._mgr.models_dir / entry.local_subdir  # type: ignore[union-attr]
            sys_prompt = (
                "You are an acclaimed hit songwriter and vocal arranger. Write vivid, singable, original, "
                "non-cliché song lyrics formatted cleanly with bracketed section headers like "
                "[Verse 1 | intimate, breathy], [Pre-Chorus | building], [Chorus | belted, hooky], [Bridge]. "
                "Match natural syllable counts and strong internal/end rhymes to the requested BPM, key, genre, and mood. "
                "Output ONLY the formatted lyrics (no preamble, no explanations)."
            )
            user_prompt = (
                f"Write lyrics about: {clean_topic}\n"
                f"Genre: {clean_genre}\n"
                f"Mood: {clean_mood}\n"
                f"Tempo: {_fmt_bpm(bpm)} BPM | Key: {key}\n"
                f"Structure: {structure}"
            )
            if existing_lyrics.strip():
                user_prompt += f"\n\nExisting lines/ideas to weave in or continue:\n{existing_lyrics.strip()[:1200]}"
            try:
                raw = _generate_with_qwen(
                    model_dir,
                    [{"role": "system", "content": sys_prompt}, {"role": "user", "content": user_prompt}],
                    max_new_tokens=560,
                    temperature=0.82,
                )
                cleaned = raw.strip().strip("`").strip()
                stats = analyze_lyrics(cleaned)
                return {
                    "lyrics": cleaned,
                    "engine": LLM_MODEL_ID,
                    "analysis": stats,
                }
            except Exception as exc:
                fallback_note = f"Local LLM unavailable ({exc}); generated offline starter template."
        else:
            fallback_note = (
                f"Model '{LLM_MODEL_ID}' is not installed locally; generated offline starter template. "
                "Download Qwen 2.5 3B Instruct in Model Manager for full custom AI songwriting."
            )

        draft = (
            f"[Verse 1 | {clean_mood}]\n"
            f"{clean_topic.capitalize()} echoing through the quiet room\n"
            f"Counting every heartbeat at {_fmt_bpm(bpm)} underneath the moon\n"
            f"Every word I swallowed climbing closer to the edge\n"
            f"Standing on the melody like walking on a ledge\n\n"
            f"[Chorus | belted, {clean_genre} in {key}]\n"
            f"Can you hear it rising when the lights go dim?\n"
            f"Pulling all the static back beneath my skin\n"
            f"Turning {clean_topic.lower()} into golden sound\n"
            f"Louder than the silence when it hits the ground"
        )
        return {
            "lyrics": draft,
            "engine": "rule_planner",
            "note": fallback_note,
            "analysis": analyze_lyrics(draft),
        }

    def chat(self, message: str, project_context: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        text = (message or "").strip()
        if not text:
            raise ValueError("Producer message cannot be empty.")

        low = text.lower()
        ctx = project_context if isinstance(project_context, dict) else {}
        actions: List[Dict[str, Any]] = []
        notes: List[str] = []

        effective_bpm = _safe_bpm(ctx.get("tempoBpm"), 120.0)
        effective_key = _safe_key(ctx.get("musicalKey"), "C Minor")

        # 1. Explicit BPM / Key extraction
        bpm_match = re.search(r"\b(\d{2,3}(?:\.\d+)?)\s*bpm\b", low)
        key_match = re.search(
            r"\b([a-g](?:#|b)?)\s*(major|minor|maj|min)\b",
            text,
            flags=re.IGNORECASE,
        )
        if bpm_match or key_match:
            if bpm_match:
                effective_bpm = _safe_bpm(bpm_match.group(1), effective_bpm)
            if key_match:
                raw_root = key_match.group(1)
                root = raw_root[0].upper() + raw_root[1:].lower()
                qual = "Minor" if key_match.group(2).lower().startswith("min") else "Major"
                effective_key = f"{root} {qual}"

            bpm_label = _fmt_bpm(effective_bpm)
            actions.append(
                {
                    "type": "set_tempo_and_key",
                    "tempoBpm": effective_bpm,
                    "musicalKey": effective_key,
                    "label": f"Set Project to {bpm_label} BPM · {effective_key}",
                }
            )
            notes.append(f"Prepared tempo/key update ({bpm_label} BPM, {effective_key}).")

        # 2. Vocal restoration / enhancement trigger
        if _RE_ENHANCE_TRIGGER.search(text):
            actions.append(
                {
                    "type": "enhance_vocal",
                    "mode": "auto",
                    "label": "AI Restore & Level Selected Vocal (48 kHz)",
                }
            )
            actions.append(
                {
                    "type": "open_widget",
                    "widgetType": "effects_rack",
                    "label": "Open Vocal Effects & Enhancer",
                }
            )
            notes.append("Queued non-destructive 48 kHz AI vocal restoration & auto-leveling.")

        # 3. Vocal Preset suggestions
        for kw, pattern, preset_id, label in _VOCAL_PRESET_RULES:
            if pattern.search(text):
                actions.append({"type": "apply_vocal_preset", "presetId": preset_id, "label": label})
                notes.append(f"Matched vocal chain preset '{preset_id}' for '{kw}'.")
                break

        # 4. Mastering Preset suggestions
        if _RE_MASTER_TRIGGER.search(text):
            matched_master = None
            for _, pattern, m_id, label in _MASTERING_PRESET_RULES:
                if pattern.search(text):
                    matched_master = (m_id, label)
                    break
            if not matched_master:
                matched_master = ("streaming_balanced", "Apply Streaming Balanced (-14 LUFS) Master")
            actions.append(
                {
                    "type": "apply_mastering_preset",
                    "presetId": matched_master[0],
                    "label": matched_master[1],
                }
            )
            notes.append(f"Recommended mastering curve '{matched_master[0]}'.")

        # 5. Track & Widget suggestions
        if _RE_HARMONY_TRIGGER.search(text):
            actions.append(
                {"type": "add_track", "name": "AI Harmony Layer", "role": "harmony", "label": "Add Harmony Track"}
            )
            actions.append(
                {"type": "open_widget", "widgetType": "harmony_doubler", "label": "Open Harmony & Doubler"}
            )
            notes.append("Added harmony track + Harmony/Doubler workflow.")

        if _RE_PITCH_TRIGGER.search(text):
            actions.append({"type": "open_widget", "widgetType": "pitch_editor", "label": "Open Pitch & Vibrato Editor"})
            notes.append("Opened Pitch Editor for natural scale snapping & vibrato sculpting.")

        if _RE_STEM_TRIGGER.search(text):
            actions.append({"type": "open_widget", "widgetType": "stem_separator", "label": "Open Stem Separator (HDemucs GPU)"})
            notes.append("Ready to separate Vocals, Bass, Drums & Other with Hybrid Demucs.")

        if _RE_DIAG_TRIGGER.search(text):
            actions.append({"type": "analyze_mix", "label": "Analyze Mix Loudness & Diagnostics"})
            actions.append({"type": "open_widget", "widgetType": "song_analyzer", "label": "Open Song Diagnostics"})
            notes.append("Prepared spectral/LUFS/hum/phase diagnostics check.")

        if _RE_WARMUP_TRIGGER.search(text):
            actions.append({"type": "open_widget", "widgetType": "vocal_practice", "label": "Open Vocal Practice & Warm-Up"})
            notes.append("Opened Vocal Practice scale guide generator.")

        wants_lyrics = bool(_RE_LYRIC_TRIGGER.search(text))
        lyrics_draft: Optional[str] = None
        engine_used = "rule_planner"
        reply = ""

        # 6. Real local GPU LLM response when Qwen2.5-3B-Instruct is installed!
        if self.llm_available() and self._mgr is not None:
            entry = self._mgr.get_entry(LLM_MODEL_ID)
            model_dir = self._mgr.models_dir / entry.local_subdir  # type: ignore[union-attr]
            action_summary = ", ".join(a["label"] for a in actions) if actions else "none"
            track_count = ctx.get("trackCount", "?")
            sys_msg = (
                "You are the built-in pro vocal producer, mix engineer, and songwriter inside Vocal Bitch DAW. "
                "Give practical, concise, accurate engineering advice (3-6 sentences unless writing lyrics). "
                "Follow standard vocal mixing fundamentals: target -12 to -6 dBFS tracking peaks, high-pass rumble at 80-100 Hz, "
                "CUT low-mid mud/boxiness at 180-450 Hz (never boost 500 Hz on a muffled mic), gently boost vocal presence/clarity "
                "at 2.5-5 kHz and airy sheen at 8-12 kHz, de-ess sibilance at 6-8 kHz, and compress vocals smoothly at 3:1-4:1 "
                "with 8-15 ms attack and 70-120 ms release. Note that 16 kHz wireless headset mics cut off above 8 kHz so "
                "Vocal Bitch's AI Restore 48k (LavaSR + UL-UNAS) restores missing upper harmonics before EQ. "
                "When asked for lyrics, write vivid original lyrics with [Verse 1] / [Chorus] headers. "
                "Mention any clickable DAW action buttons prepared below without claiming you already applied them.\n"
                f"Current project: {_fmt_bpm(effective_bpm)} BPM, {effective_key}, {track_count} tracks.\n"
                f"Prepared clickable actions: {action_summary}."
            )
            convo: List[Dict[str, str]] = [{"role": "system", "content": sys_msg}]
            with self._lock:
                recent = list(self._history)[-6:]
            for h in recent:
                convo.append({"role": h["role"], "content": str(h.get("content", ""))[:800]})
            convo.append({"role": "user", "content": text})
            try:
                llm_reply = _generate_with_qwen(
                    model_dir,
                    convo,
                    max_new_tokens=520 if wants_lyrics else 320,
                    temperature=0.78 if wants_lyrics else 0.65,
                )
                if llm_reply:
                    reply = llm_reply
                    engine_used = LLM_MODEL_ID
                    extracted = _extract_lyrics_block(llm_reply)
                    if extracted:
                        lyrics_draft = extracted
                        if not any(a.get("widgetType") == "lyrics" for a in actions):
                            actions.append({"type": "open_widget", "widgetType": "lyrics", "label": "Open Lyrics & Teleprompter"})
            except Exception:
                reply = ""

        # Deterministic lyrics + concise fallback when LLM isn't installed or failed
        if wants_lyrics and lyrics_draft is None:
            bpm_label = _fmt_bpm(effective_bpm)
            draft = (
                f"[Verse 1 | breathy, intimate]\n"
                f"Static humming in the midnight glow ({bpm_label} BPM pulse)\n"
                f"Hold the frequency before I let it go\n\n"
                f"[Chorus | belted, anthemic in {effective_key}]\n"
                f"Turn the monitor up, let the melody break\n"
                f"Every shimmer in the room is awake"
            )
            lyric_stats = analyze_lyrics(draft)
            lyrics_draft = draft
            actions.append({"type": "open_widget", "widgetType": "lyrics", "label": "Open Lyrics & Teleprompter"})
            notes.append(f"Drafted structured lyrics ({lyric_stats['line_count']} lines analyzed) ready for editing.")

        if not reply:
            if not actions:
                actions.append({"type": "enhance_vocal", "mode": "auto", "label": "AI Restore & Level Selected Vocal"})
                actions.append({"type": "apply_vocal_preset", "presetId": "clean_studio", "label": "Apply Clean Studio Vocal Preset"})
                reply = (
                    "Tell me the vibe, genre, BPM/key, or vocal/mix issue you want to fix "
                    "(for example: 'My mic sounds quiet and muffled', 'Write a dark pop chorus about neon rain', "
                    "or 'Set 128 BPM A minor, pop vocals, streaming master')."
                )
            else:
                reply = " ".join(notes)

        entry_user = {"role": "user", "content": text}
        entry_ai = {
            "role": "assistant",
            "content": reply,
            "engine": engine_used,
            "actions": copy.deepcopy(actions),
            "lyrics_draft": lyrics_draft,
        }
        with self._lock:
            self._history.append(entry_user)
            self._history.append(entry_ai)
            hist_len = len(self._history)

        return {
            "reply": reply,
            "engine": engine_used,
            "actions": actions,
            "lyrics_draft": lyrics_draft,
            "history_length": hist_len,
        }
