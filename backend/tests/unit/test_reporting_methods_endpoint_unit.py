"""The GET /projects/{id}/reporting/methods handler coroutine, called directly."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import reporting_methods
from app.schemas.prisma import PrismaCountsRead
from app.schemas.reporting_methods import MethodsFactsRead, MethodsForms, MethodsPhaseFacts

_handler = reporting_methods.get_methods_facts.__wrapped__


def _counts() -> PrismaCountsRead:
    return PrismaCountsRead(
        identified=[],
        identified_total=0,
        duplicates_removed=0,
        records_not_found=0,
        other_removed=0,
        externally_selected=0,
        selected_outside=0,
        selected_outside_groups=[],
        screening_began=True,
        screened=0,
        not_yet_screened=0,
        screened_decided=0,
        excluded=0,
        excluded_by_automation=0,
        kept_by_automation=0,
        excluded_by_reason=[],
        excluded_reasons_differ=0,
        excluded_without_reason=0,
        sought_for_retrieval=0,
        ta_included=0,
        ta_maybe=0,
        reports_not_retrieved=None,
        reports_assessed=None,
        reports_excluded_by_reason=None,
        reports_included=None,
        full_text_in_progress=None,
        studies_included=None,
        studies_reconciled_at=None,
        studies_reconciled_reports=None,
        studies_current_reports=None,
        invariant_violations=[],
    )


def _nothing() -> MethodsPhaseFacts:
    return MethodsPhaseFacts(
        decided_by_one=0,
        decided_by_two=0,
        waiting=0,
        settled_by_pair=0,
        settled_by_other=0,
        settled_after_merge=0,
        choice_changes=[],
    )


async def test_handler_returns_the_facts(monkeypatch: pytest.MonkeyPatch) -> None:
    facts = MethodsFactsRead(
        sources=[],
        dedup_bases=[],
        duplicates_by_rule=0,
        duplicates_by_person=0,
        duplicate_rule_version=None,
        title_abstract=_nothing(),
        full_text=_nothing(),
        full_text_in_progress=None,
        reports_not_retrieved=None,
        external_groups=[],
        eligibility_changes_after_screening=None,
        counts=_counts(),
        searches_without_records=[],
        forms=MethodsForms(in_review=0, forms=[]),
        search_term_suggestions=[],
        every_search_has_query=False,
    )
    patched = AsyncMock(return_value=facts)
    monkeypatch.setattr(reporting_methods.reporting_methods_service, "methods_facts", patched)
    project_id, db = uuid4(), object()

    response = await _handler(
        request=SimpleNamespace(state=SimpleNamespace(trace_id="t-1")),
        project_id=project_id,
        db=db,
        _user_sub=uuid4(),
    )

    assert response.ok is True and response.data == facts
    assert response.data.eligibility_changes_after_screening is None
    patched.assert_awaited_once_with(db, project_id)
