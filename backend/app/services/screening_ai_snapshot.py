"""The frozen shape of a pre-screen: the numbered criteria."""

from __future__ import annotations

from app.schemas.screening_ai import CriterionKind, CriterionSnapshot


def snapshot_criteria(inclusion: list[str], exclusion: list[str]) -> list[CriterionSnapshot]:
    """Protocol criteria as ``[{n, kind, text}]``: blanks dropped, ``n`` running 1..N
    continuously across the inclusion list and then the exclusion list."""
    kept: list[tuple[CriterionKind, str]] = [("inclusion", t.strip()) for t in inclusion] + [
        ("exclusion", t.strip()) for t in exclusion
    ]
    texts = [(kind, text) for kind, text in kept if text]
    return [
        CriterionSnapshot(n=n, kind=kind, text=text)
        for n, (kind, text) in enumerate(texts, start=1)
    ]
