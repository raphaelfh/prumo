"""Evidence anchors of published analysis values (ruling R10).

A published value traces to evidence exactly as ``extraction_agent_evidence`` does:
the evidence of the SELECTED decision, else (when that decision carries none) of the
proposal it came from; never a lookup by coordinate, which would surface another
reviewer's evidence. The SELECT names its columns, so ``created_by`` and
``attribution_label`` are never loaded.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, Row, and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.evidence_block_refs import evidence_is_stale
from app.models.extraction import ExtractionEvidence as Ev
from app.schemas.extraction import RegionCitationAnchor, stored_anchor
from app.schemas.mcp_article_text import block_locator
from app.services.analysis.dataset import RawValue
from app.services.evidence_reanchor import file_versions
from app.services.extraction_agent_evidence import EVIDENCE_QUOTE_CAP

ValueCoordinate = tuple[UUID, UUID, UUID]  # (run_id, instance_id, field_id)


@dataclass(frozen=True)
class EvidenceAnchor:
    article_file_id: UUID | None
    page: int | None
    locator: str | None
    quote: str | None
    stale: bool


def coordinate(value: RawValue) -> ValueCoordinate:
    return (value.run_id, value.instance_id, value.field_id)


async def anchors_for(
    db: AsyncSession, *, project_id: UUID, values: Sequence[RawValue]
) -> dict[ValueCoordinate, EvidenceAnchor]:
    """The first evidence row of each answered value that has a source decision or proposal."""
    sources = {coordinate(v): v for v in values if v.status == "answered"}
    decision_ids = {v.selected_decision_id for v in sources.values() if v.selected_decision_id}
    proposal_ids = {v.proposal_id for v in sources.values() if v.proposal_id}
    conditions: list[ColumnElement[bool]] = []
    if decision_ids:
        conditions.append(Ev.reviewer_decision_id.in_(decision_ids))
    if proposal_ids:
        conditions.append(
            and_(Ev.reviewer_decision_id.is_(None), Ev.proposal_record_id.in_(proposal_ids))
        )
    if not conditions:
        return {}
    rows = (
        await db.execute(
            select(
                Ev.reviewer_decision_id,
                Ev.proposal_record_id,
                Ev.article_file_id,
                Ev.page_number,
                Ev.position,
                Ev.text_content,
                Ev.content_version,
            )
            .where(
                Ev.project_id == project_id,
                Ev.run_id.in_({v.run_id for v in sources.values()}),
                or_(*conditions),
            )
            .order_by(Ev.rank, Ev.id)
        )
    ).all()
    by_decision: dict[UUID, list[Row[Any]]] = defaultdict(list)
    by_proposal: dict[UUID, list[Row[Any]]] = defaultdict(list)
    for row in rows:
        if row.reviewer_decision_id is not None:
            by_decision[row.reviewer_decision_id].append(row)
        elif row.proposal_record_id is not None:
            by_proposal[row.proposal_record_id].append(row)
    versions = await file_versions(db, {r.article_file_id for r in rows if r.article_file_id})

    out: dict[ValueCoordinate, EvidenceAnchor] = {}
    for key, v in sources.items():
        candidates = by_decision.get(v.selected_decision_id, []) if v.selected_decision_id else []
        if not candidates and v.proposal_id is not None:
            candidates = by_proposal.get(v.proposal_id, [])
        with_text = [r for r in candidates if r.text_content]
        if not with_text:
            continue
        row = with_text[0]
        anchor = stored_anchor(row.position)
        inner = anchor.anchor if anchor is not None else None
        anchor_page = (
            None
            if inner is None
            else inner.page
            if isinstance(inner, RegionCitationAnchor)
            else inner.range.page
        )
        page = row.page_number or anchor_page
        out[key] = EvidenceAnchor(
            article_file_id=row.article_file_id,
            page=page,
            locator=(
                block_locator(anchor_page, sorted(inner.block_ids)[0])
                if inner is not None and inner.block_ids and anchor_page is not None
                else None
            ),
            quote=row.text_content[:EVIDENCE_QUOTE_CAP],
            stale=evidence_is_stale(
                grounded=anchor is not None,
                evidence_version=row.content_version,
                file_version=versions.get(row.article_file_id) if row.article_file_id else None,
            ),
        )
    return out
