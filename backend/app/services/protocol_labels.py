"""The protocol page's labels, in English, for the file the server writes, and what
that file prints for a value.

A second copy of ``frontend/lib/copy``: ``test_protocol_labels`` compares them one by
one. The names of the PICOTS elements come from ``page_labels``, which the page is sent.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from typing import cast

from app.schemas.protocol import ProtocolFieldValue
from app.services.protocol_fields import PROTOCOL_FIELDS
from app.services.protocol_history import review_type_chosen

DESCRIPTION = "Description"
INCLUDE = "Include"
EXCLUDE = "Exclude"
GENERAL_CRITERIA = "General criteria"

_META = "protocol_metadata"
_LIVING = f"{_META}.is_living_review"
DATABASE_QUERIES = f"{_META}.database_queries"

FIELD_LABELS: Mapping[str, str] = {
    "review_title": "Title",
    f"{_META}.review_question": "Review question",
    "review_type": "Review type",
    "condition_studied": "Condition",
    "review_rationale": "Rationale",
    "review_keywords": "Keywords",
    f"{_META}.check_similar": "Similar reviews",
    f"{_META}.original_language_title": "Title in the original language",
    f"{_META}.is_living_review": "Living review",
    "eligibility_criteria.inclusion": INCLUDE,
    "eligibility_criteria.exclusion": EXCLUDE,
    "eligibility_criteria.notes": "Notes on the general criteria",
    "study_design.types": "Study designs",
    "study_design.notes": "Notes on study designs",
    "review_context": "Context and setting",
    f"{_META}.study_date_restrictions": "Study dates",
    f"{_META}.additional_outcomes": "Additional outcomes",
    f"{_META}.databases": "Databases",
    f"{_META}.search_date_from": "Search from",
    f"{_META}.search_date_to": "Search to",
    f"{_META}.language_restrictions": "Languages",
    "search_strategy": "Search strategy",
    DATABASE_QUERIES: "Search strategies for other databases",
    f"{_META}.other_id_methods": "Other sources",
    f"{_META}.unpublished_studies": "Unpublished studies",
    f"{_META}.published_search_url": "Link to the search strategy",
    f"{_META}.screening_plan": "Study selection",
    f"{_META}.data_extraction_plan": "Data extraction",
    f"{_META}.rob_plan": "Risk of bias",
    f"{_META}.data_synthesis_strategy": "Synthesis",
    f"{_META}.subgroups": "Subgroups",
    f"{_META}.reporting_bias": "Reporting bias",
    f"{_META}.certainty": "Certainty of evidence",
    f"{_META}.planned_ai_use": "Planned use of AI",
    f"{_META}.start_date": "Start date",
    f"{_META}.completion_date": "Expected end date",
    f"{_META}.named_contact": "Contact name",
    f"{_META}.named_contact_email": "Contact email",
    f"{_META}.organisational_affiliation": "Affiliation",
    f"{_META}.country": "Country",
    f"{_META}.funding": "Funding",
    f"{_META}.conflicts_of_interest": "Conflicts of interest",
    f"{_META}.review_stage": "Stage of the review",
    f"{_META}.review_status": "Status",
    f"{_META}.publication_plans": "Publication plans",
    f"{_META}.registration_id": "Registration ID",
    f"{_META}.published_protocol_url": "Link to the protocol",
    f"{_META}.other_registration_details": "Other registration details",
    f"{_META}.same_author_existing_review": "Earlier review by the same authors",
    f"{_META}.additional_info": "Additional information",
}

REVIEW_TYPE_LABELS: Mapping[str, str] = {
    "interventional": "Interventions",
    "predictive_model": "Predictive models",
    "diagnostic": "Diagnostic tests",
    "prognostic": "Prognostic factors",
    "qualitative": "Qualitative studies",
    "scoping": "Scoping review",
    "other": "Other",
}

PHASE_LABELS: Mapping[str, str] = {
    "pilot": "Pilot work (searching, testing forms)",
    "searching": "Formal searching / study identification",
    "screening": "Screening against inclusion criteria",
    "extraction": "Data extraction (or IPD receipt)",
    "rob": "Risk of bias / quality assessment",
    "synthesis": "Data synthesis",
}

STATE_LABELS: Mapping[str, str] = {
    "not_started": "Not started",
    "started": "Started",
    "completed": "Completed",
}

STATUS_LABELS: Mapping[str, str] = {
    "ongoing": "Ongoing",
    "completed_not_published": "Completed, not published",
    "completed_published": "Completed and published",
    "completed_published_being_updated": "Completed, published, being updated",
    "discontinued": "Discontinued",
}


_QUERY_ORIGINS: Mapping[str, str] = {
    "written": "",
    "converted": " (converted from PubMed, not run on the site)",
    "edited": " (converted from PubMed, then edited, not run on the site)",
}


def _entries(value: ProtocolFieldValue) -> dict[str, dict[str, str]]:
    """The queries by database, as the field reads them; nothing when nobody decided them."""
    return cast("dict[str, dict[str, str]]", value or {})


def labelled_queries(value: ProtocolFieldValue) -> list[tuple[str, str]]:
    """Each database with where its query came from, and the query, by database name."""
    return [
        (f"{name}{_QUERY_ORIGINS[entry['state']]}", entry["query"])
        for name, entry in sorted(_entries(value).items())
    ]


def rebased_queries(before: ProtocolFieldValue, after: ProtocolFieldValue) -> list[str]:
    """What to say of each query whose PubMed base alone changed: both sides print the same."""
    old = _entries(before)
    return [
        f"{name}: same text, kept for a changed PubMed strategy."
        for name, entry in sorted(_entries(after).items())
        if name in old and old[name] != entry and old[name] == {**entry, "base": old[name]["base"]}
    ]


def field_name(key: str, labels: Mapping[str, str]) -> str:
    """What a field is called out of its section: "Population: Include". ``labels`` are
    ``page_labels``."""
    column, *rest = key.split(".")
    if column == "picots":
        slot, leaf = rest
        if leaf == "description":
            return labels[slot]
        return f"{labels[slot]}: {FIELD_LABELS[f'eligibility_criteria.{leaf}']}"
    if key in ("eligibility_criteria.inclusion", "eligibility_criteria.exclusion"):
        return f"{GENERAL_CRITERIA}: {FIELD_LABELS[key]}"
    if key == "condition_studied":
        return labels.get(key, FIELD_LABELS[key])
    return FIELD_LABELS[key]


def printed(
    key: str, value: ProtocolFieldValue, *, type_chosen: bool, living_set: bool
) -> str | None:
    """The field as one text, or ``None`` when nobody decided it."""
    if key == "review_type":
        if not type_chosen or not isinstance(value, str):
            return None
        return REVIEW_TYPE_LABELS.get(value, value)
    if isinstance(value, bool):
        if value:
            return "Yes"
        return "No" if living_set else None
    if isinstance(value, list):
        return "; ".join(value) or None
    if key == DATABASE_QUERIES:
        return "\n\n".join(f"{label}:\n{query}" for label, query in labelled_queries(value)) or None
    if isinstance(value, dict):
        started = [
            f"{PHASE_LABELS.get(phase, phase)}: {STATE_LABELS.get(state, state)}"
            for phase, state in cast("dict[str, str]", value).items()
            if state != "not_started"
        ]
        return "\n".join(started) or None
    if value is None or not value.strip():
        return None
    return STATUS_LABELS.get(value, value) if key == f"{_META}.review_status" else value


def gap_fields(values: Mapping[str, ProtocolFieldValue], changed: Collection[str]) -> set[str]:
    """The fields of one stored version that would print as not decided.

    ``changed``: the fields that version changed, so somebody chose their values. The
    switch is never printed and is in no answer.
    """
    type_chosen = review_type_chosen(values["review_type"], history=(), stale=changed)
    return {
        field.key
        for field in PROTOCOL_FIELDS
        if field.kind != "switch"
        and printed(
            field.key, values[field.key], type_chosen=type_chosen, living_set=_LIVING in changed
        )
        is None
    }
