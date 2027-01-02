"""The Overview's next action: one rule table, first match wins (roadmap spec 5.7).

Pure: no database. ``choose_next_action`` reads only :class:`OverviewFacts`, which the
projection fills from caller-scoped figures, so the choice can reveal nothing the caller's
own figures do not. Order: a conflict the caller may settle; the caller's own queue, title and
abstract while it has any, then the full texts they can read, then the PDFs those still lack.
After that a manager gets the next open step of the project, from the references to Reporting,
and a reviewer the reports that are left for them. In each stage the included reports come first,
then those selected outside prumo. While nobody chose who decides a manager's own queue waits:
starting is their step, unless every record was selected outside prumo and there is nothing to
screen. While duplicates are looked for, nobody is sent to screening or to a comparison: the check
may still remove a record or find a group. A viewer gets none.

``count`` is the figure the action is about; the client never derives it.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.schemas.project_overview import OverviewActionKey, OverviewNextAction

_TA = "?tab=screening&screeningTab=title_abstract"
_FT = "?tab=screening&screeningTab=full_text"
_INCLUDED = "&scope=included"
_OUTSIDE = "&scope=external"
_EXTRACTION = f"?tab=extraction{_INCLUDED}"
_QUALITY = f"?tab=quality{_INCLUDED}"

#: THE href of each action: an app-relative query string the client renders as a link. For the
#: reports selected outside prumo, the same list with the other scope.
HREFS: dict[OverviewActionKey, str] = {
    "import_references": "?tab=articles",
    "plan_eligibility": "?tab=protocol&section=eligibility",
    "compare_duplicates": "?tab=screening&screeningTab=duplicates",
    "set_up_screening": _TA,
    "screen_title_abstract": _TA,
    "screen_full_text": _FT,
    "resolve_conflicts": "?tab=screening&screeningTab=second_look",
    "attach_missing_pdfs": f"{_FT}&show=all&pdf=missing",
    "set_up_extraction": "?tab=extraction&extractionTab=configuration",
    "publish_form": "?tab=extraction&extractionTab=configuration",
    "extract_reports": _EXTRACTION,
    "publish_extraction": _EXTRACTION,
    "choose_quality_tool": "?tab=quality",
    "assess_reports": _QUALITY,
    "publish_quality": _QUALITY,
    "open_reporting": "?tab=prisma",
}

#: What a duplicate check that has not ended may still change.
_AFTER_THE_CHECK: frozenset[OverviewActionKey] = frozenset(
    {"compare_duplicates", "set_up_screening", "screen_title_abstract", "screen_full_text"}
)


@dataclass(frozen=True, slots=True)
class ReportFacts:
    """What is in none of the three counts waits for somebody else."""

    published: int
    to_publish: int
    """Being compared, finished by everybody, or finished by the caller who works on it alone; the
    last two are told only to who may compare."""
    yours: int
    """In neither count, and not finished by the caller."""


@dataclass(frozen=True, slots=True)
class StageFacts:
    """Extraction or quality."""

    templates: int
    """The active forms or tools that ask something."""
    unpublished_form: bool
    """No active form asks anything, and one has questions that nobody published."""
    included: ReportFacts
    outside: ReportFacts
    """Of the reports selected outside prumo that screening did not include."""


@dataclass(frozen=True, slots=True)
class OverviewFacts:
    can_manage: bool
    can_review: bool
    can_arbitrate: bool
    total_references: int
    live_references: int
    """Without the removed duplicates."""
    eligibility_planned: bool
    """A criterion of either side is written, or an element of the question."""
    duplicate_groups: int
    checking_duplicates: bool
    """A duplicate check is on its way."""
    screening_configured: bool
    missing_pdfs: int
    to_screen_title_abstract: int
    to_screen_full_text: int
    """Full texts that wait for the caller and have a PDF."""
    full_texts_without_pdf: int
    """Full texts that wait for the caller and have none."""
    conflicts: int
    undecided: int
    """Records of both phases with no outcome yet, whoever they wait for; see ``screening_must_start``."""
    in_scope: int
    """The reports that screening included."""
    outside: int
    """The reports selected outside prumo that screening did not include."""
    extraction: StageFacts
    quality: StageFacts
    quality_tool_fits: bool | None
    """Whether prumo offers a tool made for the type of review; None until somebody chose one."""

    @property
    def no_quality_step(self) -> bool:
        """prumo has no tool for this type of review, and nobody chose another one."""
        return self.quality.templates == 0 and self.quality_tool_fits is False

    @property
    def screening_must_start(self) -> bool:
        """Nobody chose who decides, and not every record was selected outside prumo. ``undecided``
        need not count the records that wait for it."""
        return not self.screening_configured and not 0 < self.outside == self.live_references

    def all_published(self, stage: StageFacts) -> bool:
        return (
            stage.templates > 0
            and stage.included.published >= self.in_scope
            and stage.outside.published >= self.outside
        )


def _action(
    key: OverviewActionKey, count: int | None = None, *, outside: bool = False
) -> OverviewNextAction:
    href = HREFS[key].replace(_INCLUDED, _OUTSIDE) if outside else HREFS[key]
    return OverviewNextAction(label_key=key, href=href, count=count, outside=outside)


def _personal_work(f: OverviewFacts) -> OverviewNextAction | None:
    if f.conflicts > 0:
        return _action("resolve_conflicts", f.conflicts)
    if not f.can_review or (f.can_manage and not f.screening_configured):
        return None
    if f.to_screen_title_abstract > 0:
        return _action("screen_title_abstract", f.to_screen_title_abstract)
    if f.to_screen_full_text > 0:
        return _action("screen_full_text", f.to_screen_full_text)
    if f.full_texts_without_pdf > 0:
        return _action("attach_missing_pdfs", f.missing_pdfs)
    return None


def _manager_step(f: OverviewFacts) -> OverviewNextAction | None:
    if f.total_references == 0:
        return _action("import_references")
    if not f.eligibility_planned and f.screening_must_start:
        return _action("plan_eligibility")
    if f.duplicate_groups > 0:
        return _action("compare_duplicates", f.duplicate_groups)
    if f.screening_must_start:
        return _action("set_up_screening")
    if f.missing_pdfs > 0:
        return _action("attach_missing_pdfs", f.missing_pdfs)
    if f.in_scope + f.outside == 0:
        return None
    if f.extraction.unpublished_form:
        return _action("publish_form")
    if f.extraction.templates == 0:
        return _action("set_up_extraction", f.in_scope or f.outside, outside=f.in_scope == 0)
    if step := _open_reports(f.extraction, "extract_reports", "publish_extraction"):
        return step
    if f.quality.templates == 0:
        done = f.all_published(f.extraction) and not f.no_quality_step
        return _action("choose_quality_tool", f.in_scope + f.outside) if done else None
    return _open_reports(f.quality, "assess_reports", "publish_quality")


def _open_reports(
    stage: StageFacts,
    answer: OverviewActionKey,
    publish: OverviewActionKey,
    *,
    publishes: bool = True,
) -> OverviewNextAction | None:
    """Who may compare the answers publishes what is ready, then answers what they have not finished:
    the included reports, then those selected outside prumo."""
    for reports, outside in ((stage.included, False), (stage.outside, True)):
        if publishes and reports.to_publish > 0:
            return _action(publish, reports.to_publish, outside=outside)
        if reports.yours > 0:
            return _action(answer, reports.yours, outside=outside)
    return None


def _member_step(f: OverviewFacts) -> OverviewNextAction | None:
    return _open_reports(
        f.extraction, "extract_reports", "publish_extraction", publishes=f.can_arbitrate
    ) or _open_reports(f.quality, "assess_reports", "publish_quality", publishes=f.can_arbitrate)


def _all_published(f: OverviewFacts) -> bool:
    """Nothing of the project is open any more: every record has an outcome and every report,
    included or selected outside prumo, is published in both stages, or in extraction where there is
    no quality step."""
    stages = (f.extraction,) if f.no_quality_step else (f.extraction, f.quality)
    return (
        not f.screening_must_start
        and f.undecided == 0
        and f.in_scope + f.outside > 0
        and all(f.all_published(stage) for stage in stages)
    )


def choose_next_action(f: OverviewFacts) -> OverviewNextAction | None:
    """The one primary action for the caller, or ``None`` (a viewer, or nothing to do)."""
    if not (f.can_manage or f.can_review or f.can_arbitrate):
        return None
    action = _personal_work(f)
    if action is None and f.can_manage:
        action = _manager_step(f)
    elif action is None:
        action = _member_step(f)
    if action is None and _all_published(f):
        return _action("open_reporting", f.in_scope + f.outside)
    if f.checking_duplicates and action is not None and action.label_key in _AFTER_THE_CHECK:
        return None
    return action
