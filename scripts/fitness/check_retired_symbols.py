#!/usr/bin/env python3
"""check_retired_symbols.py — prumo fitness function (absolute, not a ratchet).

Names concepts a spec or train retired, and fails if one comes back.

Every other dead-code gate here answers "is this reachable?" — knip, vulture,
the copy-key ratchet. None of them answers "should this concept exist at
all?", so a re-added `role` column or a resurrected `POST /extraction/models`
would pass all three the moment something imported it. That is the gap this
closes: the retirement is the contract, and a symbol that is dead by
accident is indistinguishable from one that was never meant to return.

Absolute, deliberately. There is no baseline to grow: a legitimate reason to
bring one of these back is a spec change, and a spec change edits RETIRED
below with the reason in the diff.

The pattern is matched as a WORD, and only in the paths a live reference
could occupy — the migrations that dropped these objects necessarily name
them, and so do the docs that record why.

Usage:
  python check_retired_symbols.py [--repo-root P]

Exit codes: 0 (clean) | 1 (a retired symbol is back) | 2 (internal).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from dataclasses import dataclass
from pathlib import Path

# --------------------------------------------------------------------------
# The contract
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Retired:
    """One retired symbol: the spec or PR that retired it (``slice_``), and why it must not return."""

    symbol: str
    slice_: str
    why: str


RETIRED: tuple[Retired, ...] = (
    # B5 — structure is `parent_entity_type_id` + `cardinality` (0069).
    Retired(
        "ExtractionEntityRole",
        "entry-group trees B5",
        "structure is the parent link plus cardinality; the ENUM is dropped",
    ),
    Retired(
        "extraction_entity_role",
        "entry-group trees B5",
        "the Postgres ENUM 0069 dropped",
    ),
    Retired(
        "ck_extraction_entity_types_role_parent",
        "entry-group trees B5",
        "the CHECK that capped the tree at two levels",
    ),
    Retired(
        "check_model_section_parent_role",
        "entry-group trees B5",
        "the trigger that forced a child's parent to be THE container",
    ),
    Retired(
        "check_cardinality_one",
        "entry-group trees B5",
        "a SECURITY DEFINER function granted to `authenticated` with no caller",
    ),
    Retired(
        "get_by_role",
        "entry-group trees B5",
        "replaced by ExtractionEntityTypeRepository.get_root_group",
    ),
    Retired(
        "OneContainerError",
        "entry-group trees B5",
        "a template may hold several root groups, so there is no second container to refuse",
    ),
    Retired(
        "ContainerSwapUnsupportedError",
        "entry-group trees B5",
        "it reported the partial unique index 0069 dropped",
    ),
    # B6 — the model identification pipeline.
    Retired(
        "ModelExtractionService",
        "entry-group trees B6",
        "generalized into ai_extraction._sections.extract_into_instances",
    ),
    Retired(
        "ModelExtractionRequest",
        "entry-group trees B6",
        "identification is a section extraction against the group",
    ),
    Retired(
        "ModelExtractionResult",
        "entry-group trees B6",
        "identification is a section extraction against the group",
    ),
    Retired(
        "useModelExtraction",
        "entry-group trees B6",
        "EntrySection identifies through useSectionExtraction, per group",
    ),
    Retired(
        "extract_models_task",
        "entry-group trees B6",
        "a dead Celery entry point with no enqueue site",
    ),
    Retired(
        "modelExtractionClient",
        "entry-group trees B6",
        "the API client helper the retired route needed",
    ),
    # B2 — model-only manual creation.
    Retired(
        "ModelHierarchyService",
        "entry-group trees B2",
        "replaced by EntryHierarchyService, which creates an entry of ANY group",
    ),
    # Borderless density pass (docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-09-13-borderless-density-pass-design.md § 6).
    Retired(
        "SettingsCard",
        "borderless density pass PR 1",
        "settings are flat SettingsGroup/SettingsRow grids; a card frame is what the spec removed",
    ),
    Retired(
        "SettingsField",
        "borderless density pass PR 1",
        "SettingsRow owns the label/value row, its hint and its aria-describedby",
    ),
    Retired(
        "useExtractedValues",
        "run values module",
        "useRunValues hydrates both run screens by stage; one invariant, one hook",
    ),
    Retired(
        "useProposalDecision",
        "run values module",
        "the accept path, undo/redo and the guarded writer live in useRunValues",
    ),
    Retired(
        "useAiLinkMaps",
        "run values module",
        "useRunValues derives the AI link from the caller's own decisions",
    ),
    Retired(
        "sessionAdoption",
        "run values module",
        "accepting is a recorded decision; session adoption events no longer stamp links",
    ),
    Retired(
        "writeRunFieldValue",
        "run values module",
        "the autosave queue writes through useRunValues' guarded decision writer",
    ),
    Retired(
        "getSuggestionKey",
        "run values module",
        "lib/runs/coord.ts coordKey is the one coordinate encoding",
    ),
    # One stage/lock oracle for run writes: stage sets are named once, on
    # ExtractionRunStage; every run-write prologue is open_run_for_write.
    Retired(
        "NON_TERMINAL_STAGES",
        "run write oracle",
        "a module-local copy of a stage set; use ExtractionRunStage.live()",
    ),
    Retired(
        "_ACTIVE_STAGES",
        "run write oracle",
        "a module-local copy of a stage set; use ExtractionRunStage.live()",
    ),
    Retired(
        "ACTIVE_RUN_STAGES",
        "run write oracle",
        "a module-local copy of a stage set; use ExtractionRunStage.live()",
    ),
    Retired(
        "_EDITABLE_STAGES",
        "run write oracle",
        "a module-local copy of a stage set; use ExtractionRunStage.editable()",
    ),
    Retired(
        "_CURRENT_VALUE_STAGES",
        "run write oracle",
        "a module-local copy of a stage set; use ExtractionRunStage.with_current_values()",
    ),
    Retired(
        "_READY_HINT_STAGES",
        "run write oracle",
        "a module-local copy of a stage set; use ExtractionRunStage.reviewing()",
    ),
    Retired(
        "CoordinateMismatchError",
        "run write oracle",
        "coordinate refusals are RunWriteError(reason='coordinate')",
    ),
    Retired(
        "assert_coords_coherent",
        "run write oracle",
        "open_run_for_write(..., instance_id=, field_id=) binds the coordinate under the run lock",
    ),
    # One AI-extraction module: run_from_request in, every candidate landed
    # through ProposalLanding (one lock, one stage gate, one coordinate bind).
    Retired(
        "ExtractionProposalService",
        "ai extraction module",
        "proposal rows land through ProposalLanding, the one writer and its per-row rules",
    ),
    Retired(
        "record_proposal_result",
        "ai extraction module",
        "a per-row gate re-locked the run once per field; ProposalLanding.land gates once",
    ),
    Retired(
        "locked_result_filter",
        "ai extraction module",
        "the post-model re-read lives inside ProposalLanding's one gate",
    ),
    Retired(
        "GenerationCallResult",
        "ai extraction module",
        "a pass-through wrapper; ai_extraction.Generation carries engine, snapshot and attempt",
    ),
    Retired(
        "_create_suggestions",
        "ai extraction module",
        "split into the candidate build (_candidates) and ProposalLanding.land",
    ),
    # One current-run resolver: the ranking lives in current_run_repository,
    # the seam in app.services.current_run.CurrentRunResolver.
    Retired(
        "resolve_or_create_extract_run",
        "current run resolver",
        "CurrentRunResolver.resolve_or_create_extract",
    ),
    Retired(
        "_reuse_or_create_run",
        "current run resolver",
        "CurrentRunResolver.open_for_session; its created_at-only finalized order lost id ties",
    ),
    Retired(
        "resolve_form_runs",
        "current run resolver",
        "CurrentRunResolver.resolve_by_article; its created_at-only order lost id ties",
    ),
    Retired(
        "_form_runs",
        "current run resolver",
        "a parity copy of the form-run rule; current_run_repository.resolved_run_ids",
    ),
    Retired(
        "extraction_current_run",
        "current run resolver",
        "the Python re-ranking of loaded rows; CurrentRunResolver.current_by_article",
    ),
    Retired(
        "select_current_runs_by_article",
        "current run resolver",
        "CurrentRunResolver.current_by_article / current_by_template",
    ),
    Retired(
        "run_recency_key",
        "current run resolver",
        "the ranking is one ORDER BY in current_run_repository.current_runs",
    ),
    Retired(
        "last_human_activity_order",
        "current run resolver",
        "dead under the one-live-run index (0045): the live tier holds one run",
    ),
    Retired(
        "fetchScreeningQueue",
        "screening workspace S1",
        "the queue/conflicts reads were replaced by GET /screening/records",
    ),
    Retired(
        "fetchConflicts",
        "screening workspace S1",
        "the queue/conflicts reads were replaced by GET /screening/records",
    ),
    Retired(
        "get_screening_queue",
        "screening workspace S1",
        "the queue/conflicts reads were replaced by GET /screening/records",
    ),
    Retired(
        "get_screening_conflicts",
        "screening workspace S1",
        "the queue/conflicts reads were replaced by GET /screening/records",
    ),
    Retired(
        "count_awaiting_me",
        "screening workspace S1",
        "the queue/conflicts reads were replaced by GET /screening/records",
    ),
    Retired(
        "queue_page",
        "screening workspace S1",
        "the queue/conflicts reads were replaced by GET /screening/records",
    ),
    Retired(
        "ScreeningQueueItem",
        "screening workspace S1",
        "the queue/conflicts reads were replaced by GET /screening/records",
    ),
    Retired(
        "ScreeningConflictItem",
        "screening workspace S1",
        "the queue/conflicts reads were replaced by GET /screening/records",
    ),
    Retired(
        "ScreeningQueueRead",
        "screening workspace S1",
        "the queue/conflicts reads were replaced by GET /screening/records",
    ),
    Retired(
        "ScreeningConflictsRead",
        "screening workspace S1",
        "the queue/conflicts reads were replaced by GET /screening/records",
    ),
    # S2 — PRISMA counts every project article; the not-enrolled remainder is
    # "Records removed for other reasons" (spec §8.4).
    Retired(
        "imported_not_enrolled",
        "screening workspace S2",
        "PRISMA's not-enrolled count became other_removed, which excludes removed duplicates",
    ),
    Retired(
        "prismaNotEnrolled",
        "screening workspace S2",
        "the PRISMA label became prismaOtherRemoved (Records removed for other reasons)",
    ),
    # Screening rethink, entry: nobody enrolls or sends.
    Retired(
        "enroll_screening",
        "screening rethink, entry",
        "articles and kept records enter screening by themselves (database triggers)",
    ),
    Retired(
        "ScreeningEnrollRequest",
        "screening rethink, entry",
        "articles and kept records enter screening by themselves (database triggers)",
    ),
    # Who decides — stored, dated choices replaced the reviewer counts (0111).
    Retired(
        "reviewer_count_of",
        "screening policy slice",
        "who decides is a dated row; screening_policy.load_policy",
    ),
    Retired(
        "first_enrolled_at",
        "screening policy slice",
        "screening begins with a choice or an answer; screening_policy.screening_began_at",
    ),
    Retired(
        "SCREENING_SELF_ARBITRATION",
        "screening policy slice",
        "the two who screened a record settle their own differences",
    ),
    # The duplicates screen: groups are read and settled by page, not a list of pairs.
    Retired(
        "DuplicateService",
        "duplicates screen slice",
        "DuplicateReadService reads the groups; DuplicateAnswerService settles them",
    ),
    Retired(
        "write_verdicts",
        "duplicates screen slice",
        "a group is answered whole; DuplicateAnswerService.answer",
    ),
    Retired(
        "DuplicatesRead",
        "duplicates screen slice",
        "GET /duplicates/groups and /duplicates/removed answer by page",
    ),
    Retired(
        "fetchDuplicates",
        "duplicates screen slice",
        "duplicateGroupsService reads the status, the groups and the removals",
    ),
    Retired(
        "DUPLICATE_HAS_REVIEW_WORK",
        "duplicates screen slice",
        "removing a record with data asks for a yes: DUPLICATE_CONFIRM_NEEDED",
    ),
    Retired(
        "DUPLICATE_KEPT_IS_REMOVED",
        "duplicates screen slice",
        "a removed record is in no group, so the answer reads DUPLICATE_GROUP_CHANGED",
    ),
    # AI match: the pre-screen, its visibility switch and Calibration went.
    Retired(
        "visible_suggestion",
        "AI match",
        "who may see an AI result is screening_ai_results.may_see",
    ),
    Retired(
        "outcome_is_final",
        "AI match",
        "only Calibration asked it, and Calibration is gone",
    ),
    Retired(
        "hidden_outcome",
        "AI match",
        "whether somebody had seen the AI is read from the stored views; screening_ai_differences.had_seen",
    ),
    Retired(
        "ScreeningAiRunService",
        "AI match",
        "a reading starts under a consent; screening_ai_reading.queue_reading",
    ),
    Retired(
        "advance_screening_ai_run",
        "AI match",
        "advance_ai_reading, a new name so that an old worker drops the message",
    ),
    Retired(
        "set_ai_visible",
        "AI match",
        "no switch shows results: the choice of who decides says when",
    ),
    Retired(
        "SCREENING_AI_VISIBLE_LOCKED",
        "AI match",
        "the visibility switch is gone",
    ),
    Retired(
        "SCREENING_AI_SUGGESTION_STALE",
        "AI match",
        "an answer names no suggestion any more",
    ),
    Retired(
        "AiSuggestionPanel",
        "AI match",
        "what the AI found stands in Criteria, after the answer; components/screening/ai",
    ),
    Retired(
        "aiBuckets",
        "AI match",
        "the match is one number, 0 to 100, with no groups of confidence",
    ),
)

# Where a LIVE reference could sit. Everything else — migrations, docs, this
# file — necessarily names these symbols to record their removal.
SCAN_ROOTS: tuple[str, ...] = (
    "backend/app",
    "backend/tests",
    "frontend",
)

SCAN_SUFFIXES: tuple[str, ...] = (".py", ".ts", ".tsx")

# Generated from the backend, so they cannot reintroduce anything on their
# own: if a retired name appears here, the source it was generated from is
# already failing above.
EXCLUDED_DIRS: frozenset[str] = frozenset(
    {"node_modules", "__pycache__", ".git", "dist", "coverage"}
)
EXCLUDED_PATHS: tuple[str, ...] = (
    "frontend/types/api/",
    "frontend/integrations/supabase/types.ts",
    # The migration that DROPS an object names it; so does its round-trip test.
    "backend/alembic/",
    # These two ASSERT the absence — they have to name the object in SQL to
    # ask the catalogue whether it is gone. They are the retirement's own
    # guard, so forbidding the name here would forbid checking it.
    "backend/tests/integration/test_schema_drift.py",
    "backend/tests/integration/test_migration_0069_entry_group_trees.py",
)


PY_MARKERS = ('"""', "'''", "#")


def _strip_prose(text: str, suffix: str) -> list[str]:
    """Blank out comments and docstrings, keeping line numbers intact.

    A retired symbol is welcome in PROSE — half the value of a retirement is
    the note saying what used to be there and why it went. What is forbidden
    is a live REFERENCE. So the scan reads code only, and the line numbering
    survives the strip so a finding still points at the right line.
    """
    out: list[str] = []
    if suffix == ".py":
        in_doc = False
        delim = ""
        for line in text.splitlines():
            rest, kept = line, ""
            while rest:
                if in_doc:
                    end = rest.find(delim)
                    if end == -1:
                        break
                    rest, in_doc = rest[end + 3 :], False
                    continue
                hits = [i for i in (rest.find(m) for m in PY_MARKERS) if i != -1]
                if not hits:
                    kept += rest
                    break
                nxt = min(hits)
                kept += rest[:nxt]
                if rest[nxt] == "#":
                    break
                delim = rest[nxt : nxt + 3]
                rest, in_doc = rest[nxt + 3 :], True
            out.append(kept)
        return out

    in_block = False
    for line in text.splitlines():
        rest, kept = line, ""
        while rest:
            if in_block:
                end = rest.find("*/")
                if end == -1:
                    break
                rest, in_block = rest[end + 2 :], False
                continue
            line_c, block_c = rest.find("//"), rest.find("/*")
            if line_c != -1 and (block_c == -1 or line_c < block_c):
                kept += rest[:line_c]
                break
            if block_c != -1:
                kept += rest[:block_c]
                rest, in_block = rest[block_c + 2 :], True
                continue
            kept += rest
            break
        out.append(kept)
    return out


def _iter_files(repo_root: Path):
    for root_name in SCAN_ROOTS:
        root = repo_root / root_name
        if not root.is_dir():
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in EXCLUDED_DIRS]
            for name in filenames:
                if not name.endswith(SCAN_SUFFIXES):
                    continue
                path = Path(dirpath) / name
                rel = path.relative_to(repo_root).as_posix()
                if any(rel.startswith(p) for p in EXCLUDED_PATHS):
                    continue
                yield path, rel


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parents[2])
    args = parser.parse_args()
    repo_root: Path = args.repo_root.resolve()

    started = time.time()
    patterns = {r: re.compile(rf"\b{re.escape(r.symbol)}\b") for r in RETIRED}
    findings: list[str] = []

    for path, rel in _iter_files(repo_root):
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        code_lines = _strip_prose(text, path.suffix)
        for retired, pattern in patterns.items():
            for lineno, line in enumerate(code_lines, start=1):
                if pattern.search(line):
                    findings.append(
                        f"{rel}:{lineno}  {retired.symbol}  "
                        f"(retired in {retired.slice_}: {retired.why})"
                    )

    duration_ms = int((time.time() - started) * 1000)

    telemetry_out = os.environ.get("PRUMO_TELEMETRY_OUT")
    if telemetry_out:
        with open(telemetry_out, "a", encoding="utf-8") as handle:
            handle.write(
                json.dumps(
                    {
                        "check": "check_retired_symbols.py",
                        "duration_ms": duration_ms,
                        "exit_code": 1 if findings else 0,
                        "finding_count": len(findings),
                    }
                )
                + "\n"
            )

    if findings:
        print("check_retired_symbols.py: FAIL — a retired symbol is back")
        for f in findings:
            print(f"  {f}")
        print(
            "\nEach was retired by the spec or train its label names, and there is "
            "no baseline to add to. If a spec change genuinely brings one back, "
            "edit RETIRED in this file in the same diff, with the reason."
        )
        return 1

    print(
        f"check_retired_symbols: OK ({duration_ms} ms; "
        f"{len(RETIRED)} retired symbols, none present)"
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # pragma: no cover - internal failure path
        print(f"check_retired_symbols.py: internal error: {exc}", file=sys.stderr)
        sys.exit(2)
