"""The Overview's next action: one rule table, first match wins (roadmap spec 5.7).

Pure: no database. ``choose_next_action`` reads only :class:`OverviewFacts`, which the
projection fills from caller-scoped figures, so the choice can reveal nothing the caller's
own figures do not. Order: a conflict the caller may resolve, then the caller's own
queue (full text before title/abstract), then, for a manager only, the next open setup
step. A viewer gets none.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.schemas.project_overview import OverviewActionKey, OverviewNextAction

_TA = "?tab=screening&screeningTab=title_abstract"
_FT = "?tab=screening&screeningTab=full_text"

#: THE href of each action: an app-relative query string the client renders as a link.
HREFS: dict[OverviewActionKey, str] = {
    "import_references": "?tab=articles",
    "plan_eligibility": "?tab=protocol&section=eligibility",
    "set_up_screening": "?tab=screening&screeningTab=settings",
    "enroll_references": _TA,
    "screen_title_abstract": f"{_TA}&status=to_screen",
    "screen_full_text": f"{_FT}&status=to_screen",
    "resolve_conflicts": f"{_TA}&status=conflict",
    "send_to_full_text": _TA,
    "attach_missing_pdfs": f"{_FT}&pdf=missing&status=all",
    "set_up_extraction": "?tab=extraction&extractionTab=configuration",
    "open_included_reports": "?tab=extraction&scope=included",
}
_RESOLVE_FULL_TEXT = f"{_FT}&status=conflict"


@dataclass(frozen=True, slots=True)
class OverviewFacts:
    can_manage: bool
    can_review: bool
    can_arbitrate: bool
    total_references: int
    inclusion_criteria: int
    exclusion_reasons: int
    screening_configured: bool
    not_enrolled: int
    full_text_enabled: bool
    awaiting_send: int
    missing_pdfs: int
    to_screen_title_abstract: int
    to_screen_full_text: int
    conflicts_title_abstract: int
    conflicts_full_text: int
    in_scope: int
    extraction_templates: int


def _action(key: OverviewActionKey, href: str | None = None) -> OverviewNextAction:
    return OverviewNextAction(label_key=key, href=href or HREFS[key])


def _personal_work(f: OverviewFacts) -> OverviewNextAction | None:
    if f.can_arbitrate and f.conflicts_full_text > 0:
        return _action("resolve_conflicts", _RESOLVE_FULL_TEXT)
    if f.can_arbitrate and f.conflicts_title_abstract > 0:
        return _action("resolve_conflicts")
    if f.can_review and f.to_screen_full_text > 0:
        return _action("screen_full_text")
    if f.can_review and f.to_screen_title_abstract > 0:
        return _action("screen_title_abstract")
    return None


def _manager_step(f: OverviewFacts) -> OverviewNextAction | None:
    if f.total_references == 0:
        return _action("import_references")
    if f.inclusion_criteria == 0:
        return _action("plan_eligibility")
    if not f.screening_configured:
        return _action("set_up_screening")
    if f.not_enrolled > 0:
        return _action("enroll_references")
    if f.full_text_enabled and f.awaiting_send > 0:
        # Sending needs exclusion reasons (the Screening toolbar's own blocker).
        return _action("plan_eligibility" if f.exclusion_reasons == 0 else "send_to_full_text")
    if f.full_text_enabled and f.missing_pdfs > 0:
        return _action("attach_missing_pdfs")
    if f.in_scope > 0:
        return _action(
            "set_up_extraction" if f.extraction_templates == 0 else "open_included_reports"
        )
    return None


def choose_next_action(f: OverviewFacts) -> OverviewNextAction | None:
    """The one primary action for the caller, or ``None`` (a viewer, or nothing to do)."""
    if not (f.can_manage or f.can_review or f.can_arbitrate):
        return None
    personal = _personal_work(f)
    if personal is not None:
        return personal
    return _manager_step(f) if f.can_manage else None
