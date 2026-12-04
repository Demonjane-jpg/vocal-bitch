"""Local Conversational AI Producer planning validated, undoable DAW & songwriting actions."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from .backends.lyric_tools import analyze_lyrics


_VOCAL_PRESET_RULES = [
    ("metal", "metal", "Apply Metal (Clean & Harsh) Vocal Preset"),
    ("scream", "metal", "Apply Metal (Clean & Harsh) Vocal Preset"),
    ("harsh", "metal", "Apply Metal (Clean & Harsh) Vocal Preset"),
    ("goth", "gothic", "Apply Gothic Cathedral Vocal Preset"),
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
    ("indie", "indie", "Apply Indie Warm Tape Vocal Preset"),
    ("acoustic", "acoustic", "Apply Natural Acoustic Vocal Preset"),
    ("jazz", "jazz", "Apply Jazz Smooth Vocal Preset"),
    ("vintage", "warm_vintage", "Apply Warm Vintage Vocal Preset"),
    ("clean", "clean_studio", "Apply Clean Studio Vocal Preset"),
]

_MASTERING_PRESET_RULES = [
    ("streaming", "streaming_balanced", "Apply Streaming Balanced (-14 LUFS) Master"),
    ("spotify", "streaming_balanced", "Apply Streaming Balanced (-14 LUFS) Master"),
    ("warm", "warm_bright", "Apply Warm & Airy Master Preset"),
    ("airy", "warm_bright", "Apply Warm & Airy Master Preset"),
    ("punch", "punchy_modern", "Apply Punchy Modern Pop/Rock Master"),
    ("club", "club_loud", "Apply Club & Electronic Loud Master"),
    ("loud", "club_loud", "Apply Club & Electronic Loud Master"),
    ("acoustic", "acoustic_gentle", "Apply Acoustic & Dynamic Master Preset"),
]


class ProducerAgent:
    """Offline producer assistant that outputs validated executable actions for Studio."""

    def __init__(self) -> None:
        self._history: List[Dict[str, Any]] = []

    def get_history(self) -> List[Dict[str, Any]]:
        return list(self._history)

    def clear_history(self) -> None:
        self._history.clear()

    def chat(self, message: str, project_context: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        text = (message or "").strip()
        if not text:
            raise ValueError("Producer message cannot be empty.")

        low = text.lower()
        ctx = project_context or {}
        actions: List[Dict[str, Any]] = []
        notes: List[str] = []

        # 1. Explicit BPM / Key extraction
        bpm_match = re.search(r"\b(\d{2,3}(?:\.\d+)?)\s*bpm\b", low)
        key_match = re.search(
            r"\b([a-g](?:#|b)?)\s*(major|minor|maj|min)\b",
            text,
            flags=re.IGNORECASE,
        )
        if bpm_match or key_match:
            next_bpm = float(bpm_match.group(1)) if bpm_match else float(ctx.get("tempoBpm", 120.0))
            next_bpm = max(40.0, min(240.0, next_bpm))
            if key_match:
                root = key_match.group(1).upper()
                qual = "Minor" if key_match.group(2).lower().startswith("min") else "Major"
                next_key = f"{root} {qual}"
            else:
                next_key = str(ctx.get("musicalKey", "C Minor"))

            actions.append(
                {
                    "type": "set_tempo_and_key",
                    "tempoBpm": next_bpm,
                    "musicalKey": next_key,
                    "label": f"Set Project to {next_bpm:.0f} BPM · {next_key}",
                }
            )
            notes.append(f"Prepared tempo/key update ({next_bpm:.0f} BPM, {next_key}).")

        # 2. Vocal Preset suggestions
        for kw, preset_id, label in _VOCAL_PRESET_RULES:
            if kw in low:
                actions.append({"type": "apply_vocal_preset", "presetId": preset_id, "label": label})
                notes.append(f"Matched vocal chain preset '{preset_id}' for '{kw}'.")
                break

        # 3. Mastering Preset suggestions
        if "master" in low or "loud" in low or "lufs" in low or "streaming" in low or "spotify" in low:
            matched_master = None
            for kw, m_id, label in _MASTERING_PRESET_RULES:
                if kw in low:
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
        if "harmony" in low or "harmonies" in low or "choir" in low or "double" in low:
            actions.append(
                {"type": "add_track", "name": "AI Harmony Layer", "role": "harmony", "label": "Add Harmony Track"}
            )
            actions.append(
                {"type": "open_widget", "widgetType": "harmony_doubler", "label": "Open Harmony & Doubler"}
            )
            notes.append("Added harmony track + Harmony/Doubler workflow.")

        if "pitch" in low or "tune" in low or "vibrato" in low or "flat" in low or "sharp" in low:
            actions.append({"type": "open_widget", "widgetType": "pitch_editor", "label": "Open Pitch & Vibrato Editor"})
            notes.append("Opened Pitch Editor for scale snapping & vibrato sculpting.")

        if "stem" in low or "separate" in low or "isolate" in low or "karaoke" in low:
            actions.append({"type": "open_widget", "widgetType": "stem_separator", "label": "Open Stem Separator"})
            notes.append("Ready to extract Vocals, Bass, Drums & Other locally.")

        if "hum" in low or "noise" in low or "clip" in low or "analyz" in low or "mix check" in low:
            actions.append({"type": "analyze_mix", "label": "Analyze Mix Loudness & Diagnostics"})
            actions.append({"type": "open_widget", "widgetType": "song_analyzer", "label": "Open Song Diagnostics"})
            notes.append("Prepared spectral/LUFS/hum/phase diagnostics check.")

        if "warm" in low or "warmup" in low or "warm-up" in low or "practice" in low:
            actions.append({"type": "open_widget", "widgetType": "vocal_practice", "label": "Open Vocal Practice & Warm-Up"})
            notes.append("Opened Vocal Practice scale guide generator.")

        # 5. Structured Lyrics Helper
        lyrics_draft: Optional[str] = None
        if "lyric" in low or "verse" in low or "chorus" in low or "write a song" in low or "hook" in low:
            key_str = str(ctx.get("musicalKey", "C Minor"))
            bpm_val = float(ctx.get("tempoBpm", 120.0))
            draft = (
                f"[Verse 1 | breathy, intimate]\n"
                f"Static humming in the midnight glow ({bpm_val:.0f} BPM pulse)\n"
                f"Hold the frequency before I let it go\n\n"
                f"[Chorus | belted, anthemic in {key_str}]\n"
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
            "actions": actions,
            "lyrics_draft": lyrics_draft,
        }
        self._history.append(entry_user)
        self._history.append(entry_ai)

        return {
            "reply": reply,
            "actions": actions,
            "lyrics_draft": lyrics_draft,
            "history_length": len(self._history),
        }
