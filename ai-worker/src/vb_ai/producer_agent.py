"""Local Conversational AI Producer planning validated, undoable DAW & songwriting actions."""

from __future__ import annotations

from collections import deque
import copy
import math
import re
import threading
from typing import Any, Deque, Dict, List, Optional, Tuple

from .backends.lyric_tools import analyze_lyrics


def _compile_kw(kw: str) -> re.Pattern[str]:
    # Word boundaries around alphanumeric edges; allow punctuation like 'r&b' or 'hip-hop'.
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
_RE_LYRIC_TRIGGER = re.compile(r"\b(?:lyric|lyrics|verse|chorus|write a song|hook)\b", re.IGNORECASE)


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


class ProducerAgent:
    """Offline producer assistant that outputs validated executable actions for Studio."""

    def __init__(self, max_history: int = 200) -> None:
        cap = max(2, int(max_history))
        if cap % 2 == 1:
            cap += 1
        self._history: Deque[Dict[str, Any]] = deque(maxlen=cap)
        self._lock = threading.Lock()

    def get_history(self) -> List[Dict[str, Any]]:
        with self._lock:
            return copy.deepcopy(list(self._history))

    def clear_history(self) -> None:
        with self._lock:
            self._history.clear()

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

        # 2. Vocal Preset suggestions (word-boundary matched)
        for kw, pattern, preset_id, label in _VOCAL_PRESET_RULES:
            if pattern.search(text):
                actions.append({"type": "apply_vocal_preset", "presetId": preset_id, "label": label})
                notes.append(f"Matched vocal chain preset '{preset_id}' for '{kw}'.")
                break

        # 3. Mastering Preset suggestions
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

        # 4. Track & Widget suggestions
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
            notes.append("Opened Pitch Editor for scale snapping & vibrato sculpting.")

        if _RE_STEM_TRIGGER.search(text):
            actions.append({"type": "open_widget", "widgetType": "stem_separator", "label": "Open Stem Separator"})
            notes.append("Ready to extract Vocals, Bass, Drums & Other locally.")

        if _RE_DIAG_TRIGGER.search(text):
            actions.append({"type": "analyze_mix", "label": "Analyze Mix Loudness & Diagnostics"})
            actions.append({"type": "open_widget", "widgetType": "song_analyzer", "label": "Open Song Diagnostics"})
            notes.append("Prepared spectral/LUFS/hum/phase diagnostics check.")

        if _RE_WARMUP_TRIGGER.search(text):
            actions.append({"type": "open_widget", "widgetType": "vocal_practice", "label": "Open Vocal Practice & Warm-Up"})
            notes.append("Opened Vocal Practice scale guide generator.")

        # 5. Structured Lyrics Helper (reuses same-turn BPM/key updates!)
        lyrics_draft: Optional[str] = None
        if _RE_LYRIC_TRIGGER.search(text):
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
            notes.append(
                f"Drafted structured lyrics ({lyric_stats['line_count']} lines analyzed) ready for editing."
            )

        if not actions:
            actions.append({"type": "open_widget", "widgetType": "song_analyzer", "label": "Open Song & Mix Diagnostics"})
            actions.append({"type": "apply_vocal_preset", "presetId": "clean_studio", "label": "Apply Clean Studio Vocal Preset"})
            reply = (
                "Tell me the vibe, genre, BPM/key, or mix issue you want to tackle (for example: "
                "'Set 128 BPM A minor, pop vocals, streaming master, add harmonies'). "
                "Here are safe starter actions you can apply right away:"
            )
        else:
            reply = " ".join(notes)

        entry_user = {"role": "user", "content": text}
        entry_ai = {
            "role": "assistant",
            "content": reply,
            "actions": copy.deepcopy(actions),
            "lyrics_draft": lyrics_draft,
        }
        with self._lock:
            self._history.append(entry_user)
            self._history.append(entry_ai)
            hist_len = len(self._history)

        return {
            "reply": reply,
            "actions": actions,
            "lyrics_draft": lyrics_draft,
            "history_length": hist_len,
        }
