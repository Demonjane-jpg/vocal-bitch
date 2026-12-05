"""Songwriting & lyrical analysis utilities (performance tag parsing, syllables, repetition)."""

from __future__ import annotations

from collections import Counter
import re
from typing import List, Tuple

_TAG_PATTERN = re.compile(r"\[([^\[\]]*)\]")
_LRC_TIME_RE = re.compile(r"^\d{1,3}:\d{2}(?:[.:]\d{1,3})?$")
_LRC_META_RE = re.compile(r"^(?:ti|ar|al|au|lr|length|by|offset|re|tool|ve):.*$", re.IGNORECASE)
_WORD_PATTERN = re.compile(r"[^\W\d_]+(?:'[^\W\d_]+)*", re.UNICODE)
_VOWEL_GROUP = re.compile(r"[aeiouyàáâãäåèéêëìíîïòóôõöùúûü]+", re.IGNORECASE)


def count_word_syllables(word: str) -> int:
    w = (word or "").lower().strip("'")
    if not w:
        return 0
    w = re.sub(r"(?:[^laeiouy]es|[^dt]ed|[^laeiouy]e)$", "", w)
    w = re.sub(r"^y", "", w)
    groups = _VOWEL_GROUP.findall(w)
    return max(1, len(groups))


def parse_performance_tags(lyrics: str | None) -> Tuple[List[str], str]:
    """Extracts bracketed performance cues ([Whispered intro], [Explosive chorus]) cleanly, ignoring LRC timestamps."""
    text = lyrics or ""
    tags: List[str] = []
    clean_lines: List[str] = []

    for line in text.splitlines():
        work = line
        # Strip innermost bracket groups iteratively so nested brackets like [[Verse]] don't leave stray delimiters.
        for _ in range(8):
            matches = list(_TAG_PATTERN.finditer(work))
            if not matches:
                break
            for m in matches:
                inner = m.group(1).strip()
                if not inner:
                    continue
                if _LRC_TIME_RE.fullmatch(inner) or _LRC_META_RE.fullmatch(inner):
                    continue
                tags.append(inner)
            work = _TAG_PATTERN.sub("", work)
        stripped = work.replace("[", "").replace("]", "").strip()
        if stripped:
            clean_lines.append(stripped)
    return tags, "\n".join(clean_lines)


def analyze_lyrics(lyrics: str | None) -> dict:
    tags, clean_text = parse_performance_tags(lyrics)
    line_stats = []
    all_words: List[str] = []

    for idx, line in enumerate(clean_text.splitlines(), start=1):
        words = _WORD_PATTERN.findall(line)
        syllables = sum(count_word_syllables(w) for w in words)
        for w in words:
            norm = w.strip("'").lower()
            if len(norm) > 3:
                all_words.append(norm)
        line_stats.append(
            {
                "line_number": idx,
                "text": line,
                "word_count": len(words),
                "syllable_count": syllables,
            }
        )

    counts = Counter(all_words)
    repeated = [{"word": w, "count": c} for w, c in counts.most_common(8) if c >= 3]

    return {
        "performance_tags": tags,
        "clean_singable_lyrics": clean_text,
        "line_count": len(line_stats),
        "lines": line_stats,
        "repeated_words": repeated,
    }
