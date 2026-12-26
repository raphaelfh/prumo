"""AI calibration: how the pre-screen compares with the humans, computed on read.

A report only: nothing here writes a decision (constitution IX, the AI never decides).
The comparison runs over the blind PREFIX of the queue: the longest run of records, from
the start, whose outcome was reached with the AI hidden (``hidden_outcome``, THE
predicate). Positive = include or maybe, on both sides. Every prefix-derived figure is
returned to managers only: the prefix boundary would show which queue position is pending,
in conflict or AI-exposed.
"""

from __future__ import annotations

import math
from collections import Counter, defaultdict
from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT
from app.repositories.screening_ai_repository import (
    KeyedSuggestion,
    QueueEntry,
    RunKeyRow,
    ScreeningAiRepository,
)
from app.schemas.screening_ai import (
    CalibrationFigure,
    CalibrationKeyRead,
    DisagreementRead,
    PrefixRead,
    RunKey,
    ScreeningAiEngineRead,
    ScreeningAiPromptRead,
    ScreeningCalibrationRead,
)
from app.services.duplicate_read_service import waiting_groups
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
    assignment_states,
    outcome_is_final,
)
from app.services.screening_policy import load_policy

_Z = 1.959964
_POSITIVE = ("include", "maybe")


def wilson_interval(successes: int, n: int, z: float = _Z) -> tuple[float, float] | None:
    """The Wilson score interval of ``successes`` out of ``n``, clamped to [0, 1]; ``None`` when ``n`` is 0."""
    if n == 0:
        return None
    p = successes / n
    denom = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return max(0.0, centre - half), min(1.0, centre + half)


def confusion(pairs: Sequence[tuple[str, str]]) -> tuple[int, int, int, int]:
    """``(tp, fn, fp, tn)`` of ``(human, ai)`` decision pairs; include and maybe are positive."""
    tp = fn = fp = tn = 0
    for human, ai in pairs:
        if human in _POSITIVE:
            tp, fn = (tp + 1, fn) if ai in _POSITIVE else (tp, fn + 1)
        else:
            fp, tn = (fp + 1, tn) if ai in _POSITIVE else (fp, tn + 1)
    return tp, fn, fp, tn


def hidden_outcome(snapshot: AssignmentSnapshot) -> bool:
    """THE "the outcome was made with the AI hidden" predicate.

    Decided, and the flag of what produced the outcome is false: the ruling for an
    arbitrated outcome, otherwise every current decision.
    """
    outcome = snapshot.state.outcome
    if snapshot.state.phase != "decided" or outcome is None:
        return False
    if outcome.kind == "arbitrated":
        return snapshot.ruling is not None and not snapshot.ruling.ai_visible_at_decision
    return not any(d.ai_visible_at_decision for d in snapshot.decisions)


def _figure(successes: int, n: int) -> CalibrationFigure | None:
    interval = wilson_interval(successes, n)
    if interval is None:
        return None
    return CalibrationFigure(value=successes / n, low=interval[0], high=interval[1], n=n)


def _provenance(row: RunKeyRow) -> CalibrationKeyRead:
    return CalibrationKeyRead(
        engine=ScreeningAiEngineRead(provider=row.key.provider, model=row.key.model),
        prompt=ScreeningAiPromptRead(
            name=row.prompt_name,
            version=row.key.prompt_version,
            protocol_revision=row.key.protocol_revision,
        ),
        first_run_at=row.first_run_at,
        last_run_at=row.last_run_at,
        tp=None,
        fn=None,
        fp=None,
        tn=None,
        human_positive=None,
        recall=None,
        specificity=None,
        no_abstract=None,
        failed=None,
        not_run=None,
        disagreements=None,
        disagreements_withheld=None,
    )


def _latest_per_assignment(
    rows: Sequence[KeyedSuggestion],
) -> dict[RunKey, dict[UUID, KeyedSuggestion]]:
    """Per run key and assignment: the latest ``ok`` row, else the latest row (rows arrive newest first)."""
    chosen: dict[RunKey, dict[UUID, KeyedSuggestion]] = defaultdict(dict)
    for row in rows:
        current = chosen[row.key].get(row.assignment_id)
        if current is None or (current.outcome != "ok" and row.outcome == "ok"):
            chosen[row.key][row.assignment_id] = row
    return chosen


class ScreeningCalibrationService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.repo = ScreeningAiRepository(db)

    async def read(self, project_id: UUID, *, is_manager: bool) -> ScreeningCalibrationRead:
        policy = await load_policy(self.db, project_id)
        if not policy.configured:
            return ScreeningCalibrationRead(
                prefix_size=0 if is_manager else None,
                prefix_by_enrollment=[] if is_manager else None,
                keys=[],
            )
        key_rows = await self.repo.run_keys(project_id)
        if not is_manager:
            return ScreeningCalibrationRead(
                prefix_size=None, prefix_by_enrollment=None, keys=[_provenance(r) for r in key_rows]
            )
        queue = await self.repo.queue(project_id)
        snapshots = await assignment_states(
            self.db,
            project_id=project_id,
            phase=TITLE_ABSTRACT,
            policy=policy,
            assignment_ids=[entry.assignment_id for entry in queue],
        )
        prefix: list[QueueEntry] = []
        for entry in queue:
            snapshot = snapshots.get(entry.assignment_id)
            if snapshot is None or not hidden_outcome(snapshot):
                break
            prefix.append(entry)
        rows = await self.repo.suggestions_by_key(project_id, [e.assignment_id for e in prefix])
        by_key = _latest_per_assignment(rows)
        # Only a listed verdict asks for the groups.
        groups = await waiting_groups(self.db, project_id) if rows else []
        waiting = {copy.article_id for group in groups for copy in group.copies}
        keys = [
            self._key_figures(row, prefix, snapshots, by_key.get(row.key, {}), waiting)
            for row in key_rows
        ]
        return ScreeningCalibrationRead(
            prefix_size=len(prefix), prefix_by_enrollment=_by_enrollment(queue, prefix), keys=keys
        )

    @staticmethod
    def _key_figures(
        row: RunKeyRow,
        prefix: list[QueueEntry],
        snapshots: dict[UUID, AssignmentSnapshot],
        latest: dict[UUID, KeyedSuggestion],
        waiting: set[UUID],
    ) -> CalibrationKeyRead:
        pairs: list[tuple[str, str]] = []
        disagreements: list[DisagreementRead] = []
        withheld = 0
        outcomes: Counter[str] = Counter()
        for entry in prefix:
            suggestion = latest.get(entry.assignment_id)
            if suggestion is None:
                outcomes["not_run"] += 1
            elif suggestion.outcome != "ok":
                outcomes[suggestion.outcome] += 1
            else:
                outcome = snapshots[entry.assignment_id].state.outcome
                assert outcome is not None and suggestion.suggestion is not None  # prefix: decided
                pairs.append((outcome.decision, suggestion.suggestion))
                if (outcome.decision in _POSITIVE) == (suggestion.suggestion in _POSITIVE):
                    continue
                # The list shows the AI's verdict: only on records nobody can still change,
                # else a manager who read it could re-decide with the AI hidden (blind).
                if not outcome_is_final(
                    snapshots[entry.assignment_id],
                    TITLE_ABSTRACT,
                    in_waiting_group=entry.article_id in waiting,
                ):
                    withheld += 1
                else:
                    disagreements.append(
                        DisagreementRead(
                            assignment_id=entry.assignment_id,
                            article_id=entry.article_id,
                            title=entry.title,
                            human_decision=outcome.decision,
                            human_reasons=(
                                [outcome.exclusion_reason] if outcome.exclusion_reason else []
                            ),
                            ai_suggestion=suggestion.suggestion,
                            ai_reason=suggestion.reason or "",
                        )
                    )
        tp, fn, fp, tn = confusion(pairs)
        return _provenance(row).model_copy(
            update={
                "tp": tp,
                "fn": fn,
                "fp": fp,
                "tn": tn,
                "human_positive": tp + fn,
                "recall": _figure(tp, tp + fn),
                "specificity": _figure(tn, tn + fp),
                "no_abstract": outcomes["no_abstract"],
                "failed": outcomes["failed"],
                "not_run": outcomes["not_run"],
                "disagreements": disagreements,
                "disagreements_withheld": withheld,
            }
        )


def _by_enrollment(queue: list[QueueEntry], prefix: list[QueueEntry]) -> list[PrefixRead]:
    enrolled = Counter(entry.enrolled_at for entry in queue)
    in_prefix = Counter(entry.enrolled_at for entry in prefix)
    return [
        PrefixRead(enrolled_at=at, enrolled=enrolled[at], in_prefix=in_prefix[at])
        for at in sorted(enrolled)
    ]
