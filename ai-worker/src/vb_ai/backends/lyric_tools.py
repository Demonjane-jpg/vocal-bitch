"""Songwriting & lyrical analysis utilities (performance tag parsing, syllables, repetition)."""

from __future__ import annotations

from collections import Counter
import re
from typing import List, Tuple

_TAG_PATTERN = re.compile(r"\[([^\[\]]+)\]")
_WORD_PATTERN = re.compile(r"[A-Za-z']+")
_VOWEL_GROUP = re.compile(r"[aeiouy]{1,2}")


def count_word_syllables(word: str) -> int:
    w = word.lower().strip("'")
    if not w:
        return 0
    w = re.sub(r"(?:[^laeiouy]es|ed|[^laeiouy]e)$", "", w)
    w = re.sub(r"^y", "", w)
    groups = _VOWEL_GROUP.findall(w)
    return max(1, len(groups)) if groups else 1


def parse_performance_tags(lyrics: str) -> Tuple[List[str], str]:
    """Extracts bracketed performance cues ([Whispered intro], [Explosive chorus]) cleanly."""
    tags = [m.group(1).strip() for m in _TAG_PATTERN.finditer(lyrics)]
    clean_lines = []
    for line in lyrics.splitlines():
        stripped = _TAG_PATTERN.sub("", line).strip()
        if stripped:
            clean_lines.append(stripped)
    return tags, "\n".join(clean_lines)


def analyze_lyrics(lyrics: str) -> dict:
    tags, clean_text = parse_performance_tags(lyrics)
    line_stats = []
    all_words: List[str] = []

    for idx, line in enumerate(clean_text.splitlines(), start=1):
        words = _WORD_PATTERN.findall(line)
        syllables = sum(count_word_syllables(w) for w in words)
        all_words.extend(w.lower() for w in words if len(w) > 3)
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
