from dataclasses import dataclass
from math import isfinite


@dataclass(frozen=True)
class TimedEntry:
    start: float
    end: float
    text: str


def merge_chunk_entries(chunks: list[tuple[float, list[TimedEntry]]]) -> list[TimedEntry]:
    """Apply capture offsets, discard invalid segments, and remove overlaps."""
    merged: list[TimedEntry] = []
    for offset, entries in sorted(chunks, key=lambda chunk: chunk[0]):
        if not isfinite(offset) or offset < 0:
            continue
        for entry in entries:
            start = float(entry.start)
            end = float(entry.end)
            text = " ".join(str(entry.text).split())
            if not text or not isfinite(start) or not isfinite(end):
                continue
            start += offset
            end += offset
            if start < 0 or end <= start:
                continue
            candidate = TimedEntry(start, end, text)
            if merged and candidate.text == merged[-1].text:
                continue
            merged.append(candidate)
    return merged
