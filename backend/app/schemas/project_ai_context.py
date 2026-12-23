"""Loose read shapes for the project's AI review context.

The read model carries BOTH the stored slots and the labels the prompt uses for
them (see ``project_ai_context``). These shapes are loose on purpose: rows
written before the write bounds existed may hold anything, and a read must not
refuse them.
"""

from __future__ import annotations

from pydantic import BaseModel, Field


class EligibilityCriteriaRead(BaseModel):
    """Loose read shape for project eligibility criteria (legacy rows may be unbounded)."""

    inclusion: list[str] = Field(default_factory=list)
    exclusion: list[str] = Field(default_factory=list)
    notes: str = ""


class StudyDesignRead(BaseModel):
    """Loose read shape for eligible study designs (legacy rows may be unbounded)."""

    types: list[str] = Field(default_factory=list)
    notes: str = ""


class PicotsSlot(BaseModel):
    """One PICOTS slot. Flat since migration 0063 — ``timing`` included."""

    description: str = ""
    inclusion: list[str] = Field(default_factory=list)
    exclusion: list[str] = Field(default_factory=list)


class PicotsSlots(BaseModel):
    """The six slots, in the instrument's P-I-C-O-T-S order."""

    population: PicotsSlot = Field(default_factory=PicotsSlot)
    index_models: PicotsSlot = Field(default_factory=PicotsSlot)
    comparator_models: PicotsSlot = Field(default_factory=PicotsSlot)
    outcomes: PicotsSlot = Field(default_factory=PicotsSlot)
    timing: PicotsSlot = Field(default_factory=PicotsSlot)
    setting_and_intended_use: PicotsSlot = Field(default_factory=PicotsSlot)
