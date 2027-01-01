---
status: shipped
last_reviewed: 2026-12-22
owner: '@raphaelfh'
shipped_on: 2026-12-22
---

# Protocol versions (slice `versions`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1137.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every write to a project's protocol, from any surface, leaves one restorable version, and the page of the next slice gets its read, save, history and restore endpoints.

**Architecture:** An insert-only table `protocol_versions` holds raw snapshots; current values stay on `projects`. One wrapper, `versioned_write`, takes the row lock, remembers the state before, runs the writer, and cuts at most one version afterwards (preceded, when needed, by the starting point or by a change made outside). A pure registry, `protocol_fields.py`, names every field once and is the only reader used for "changed", "empty", merge and diff.

**Tech Stack:** FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, Postgres (Supabase), pytest.

**Spec:** [`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md`](../../../specs/archive/2027-01-01-shipped-sweep/2026-12-22-planning-protocol-design.md), section 8 item 1 and the `versions` rows of section 9. Sections 6.4, 6.7 and 7 hold the rules.

## Global Constraints

- **Read `$WT/.claude/agents/ship-implementer-backend.md` first and work by it** (you may be a general engineer; that file is your seat). Where it and this plan differ, this plan wins. Load the skills it lists.
- **Worktree.** `WT=/Users/agent/claude-remote/Apps/prumo/.claude/worktrees/pp-versions`, branch `claude/pp-versions`. Absolute paths; run `pwd` first; never push.
- **Red first:** every test a task names, unit and MCP assertions included, is written and seen failing before that task's implementation step. English only. Ruff line length 100, Python 3.11 syntax (no PEP 695 generics).
- **Layers:** endpoint → service → repository → model. Endpoints call no repository. Repositories and services `flush()`; the endpoint or MCP tool commits once.
- **Shared local DB, head `0104_article_write_reviewer_rls`.** Anything that needs 0105 is ONE command. It refuses to start unless the DB is at 0104 and always downgrades, also after a failure. Below, `CHAIN <args>` means exactly this, with `<args>` after `pytest`:

  ```bash
  cd "$WT/backend" && bash -c '
    uv run alembic current 2>/dev/null | grep -q "^0104_" || { echo "DB not at 0104: stop"; exit 1; }
    trap "uv run alembic downgrade 0104_article_write_reviewer_rls; uv run alembic current" EXIT
    uv run alembic upgrade head && uv run pytest "$@" && uv run alembic check
  ' _ <args>
  ```

  The last line printed must be `0104_article_write_reviewer_rls`. Never `alembic stamp`, `make db-fresh` or `make reset-db`. Never run two chains at once. If the DB is not at 0104, stop and report.
- **Contracts that must not move:** `revision` / `expected_revision` of `set_review_question` and `PUT /ai-context`; `expected` of `update_project_details` and `PATCH /details`; both REST response models; when `protocol_revision` moves for those writers; the prompt text.
- **Counter:** `protocol_revision` moves only for PICOTS, eligibility, study design, review type and the "send to AI" switch, at most once per transaction, always up.
- **Origins, exactly:** `edit`, `ai_draft`, `agent`, `restore`, `baseline`, `external`. Never the word "approved". Notes: at most 500 characters, blank becomes null.
- **API:** `ApiResponse[T]` with typed models; every `responses=` entry is an inline dict with a literal `"description"`; `@limiter.limit("60/minute")` on reads, `"30/minute"` on writes; reads use `require_project_scope`, writes `require_project_manager` (both 403 for an outsider, as `/ai-context` answers). Request models set `extra="forbid"`.
- After any route or schema change run `npm run generate:api-types` from `$WT` and commit `frontend/types/api/{openapi.json,schema.d.ts}`.
- Handler lines get no coverage through the ASGI client: each new endpoint also gets a direct-call unit test (`fn.__wrapped__`, collaborators patched in the endpoint module), as in `tests/unit/test_project_details_endpoint_unit.py`. It asserts the envelope and `trace_id`, the arguments passed to the service, and for a write exactly one commit, none when the service raises.
- Before each commit: `cd "$WT/backend" && uv run ruff check --fix . && uv run ruff format .`, then `python3 scripts/fitness/check_scope_guards.py` and `python3 scripts/fitness/check_layered_arch.py` from `$WT`. Vulture runs in Task 7 (a symbol may wait one task for its caller).
- Each commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

1. **Pasted text with a NUL character** (common from PDF) → 422 naming the problem, never a 500. Test: Task 5.
2. **A client that sends the whole document with one edit**, while a colleague changed another field → only the real edit counts, the colleague's change survives, no clash. Test: Task 5.
3. **Two managers on a project that has no version yet** → the second save still merges or clashes correctly. Test: Task 5.
4. **The page shows a change made outside the editor, then the user edits that same field** → it saves; no clash the user cannot escape. Test: Task 5.
5. **The author of a version left the project** → the list still names them and says they are no longer a member. Test: Task 6.

## Rulings

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | Insert-only needs a NEW trigger function. The 0081 `refuse_append_only_change` exempts the table owner, and the backend connects as the owner | The spec says enforced in the database | Low: one function |
| R2 | DELETE is allowed only when the parent project row is already gone (the 0043 cascade carve-out) | `DELETE /projects/{id}` must cascade | High without it: projects become undeletable |
| R3 | `author_id` is `ON DELETE RESTRICT`, like screening decisions and duplicate verdicts | `SET NULL` is an UPDATE, which the trigger refuses. No account-deletion flow exists | A future account deletion must decide what to do |
| R4 | Each row also stores `changed_fields` (keys that differ from the previous version) | Marks, the list and the Methods count then never load snapshots. It is a fact of the insert; marks stay derived | Low: recomputable from snapshots |
| R5 | `versioned_write` wraps the writers; `set_ai_context` and `update_details` do not cut by themselves | The state before is needed, and a page save must cut once | A future direct caller loses its author; the change is then kept as `external` |
| R6 | Two numbers on the page read: `version` (latest stored, null when none) and `base_version` (the number the shown state has, or will get at the next cut) | A GET cannot insert. Without it, an outside change the user saw would clash forever | Low: `document` slice echoes one more field |
| R7 | A save or restore whose `base_version` cannot be resolved treats every submitted field that differs from the current value as a clash | Never overwrite what was not seen | A rare extra clash |
| R8 | Save is `PATCH` with a partial nested document; unset means untouched | Reuses the existing bounds; stays typed | Low |
| R9 | `missing` is NOT built. The needed flag, the label key and a published field catalogue wait for `document` too: the registry holds only key, section, kind, column and path | Nothing in this slice uses them; the three-keyword rule and the Overview swap are not free | `document` adds two attributes |
| R10 | Choice, yes/no and stage fields count as content only when a person's or an AI's version set them. The switch never counts and never carries a mark | Spec section 7 | Low |
| R11 | An `external` version sets neither origin: it clears an AI mark and does not make a default count as set | Nobody known wrote it | Low |
| R12 | The Methods fact also carries `recorded_from`. Versions start with this release, so zero changes on an older project does not mean none happened | Otherwise the Methods text would claim something false | `connect` must word it |
| R13 | An `external` version that changes criteria counts, dated when it was captured | The real date is unknown | A date may be late |
| R14 | REST responses of the two old endpoints do not gain `version`; only MCP results do | Spec section 8 | Low |
| R15 | Recorded, not built: a `base_version` that stands for an uncaptured outside change can hide a SECOND outside change made between the read and the save | Only a seed, a migration or manual SQL can make one; a content fingerprint is not worth it | The save overwrites that second change without a clash; the overwritten state is kept as an `external` version and can be restored |

## File Structure

| File (under `backend/`) | Responsibility |
|---|---|
| `alembic/versions/0105_protocol_versions.py`, `app/models/protocol_version.py` | the table |
| `app/schemas/protocol.py` | wire models of the page and of versions |
| `app/utils/nul.py` | the one NUL finder, shared with the MCP errors |
| `app/services/protocol_fields.py` | registry; pure: values, diff, merge, document |
| `app/services/project_protocol.py` | the one writer of protocol columns, the counter and the switch |
| `app/repositories/protocol_version_repository.py` | queries on versions |
| `app/services/protocol_version_service.py` | `versioned_write`, guard, list, detail |
| `app/services/protocol_history.py` | pure: origins, marks, emptiness, eligibility changes |
| `app/services/protocol_page_service.py` | page read, save, restore |
| `app/api/v1/endpoints/project_protocol.py` | the five routes |

---

### Task 1: The insert-only `protocol_versions` table

**Files:**
- Create: `backend/alembic/versions/0105_protocol_versions.py`, `backend/app/models/protocol_version.py`
- Modify: `backend/app/models/__init__.py`, `backend/app/infrastructure/privileges/manifest.json` (generated)
- Test: `backend/tests/integration/test_protocol_versions_table.py` (new), `backend/tests/integration/test_migration_roundtrip.py`

**Interfaces:**
- Consumes: nothing.
- Produces: `ProtocolVersion(Base, UUIDMixin)` in `app.models.protocol_version`, columns below; `__tablename__ = "protocol_versions"`.

| Column | Type | Rule |
|---|---|---|
| `id` | uuid | primary key |
| `project_id` | uuid, not null | FK `public.projects.id` `ON DELETE CASCADE`, name `protocol_versions_project_id_fkey` |
| `number` | integer, not null | unique with `project_id`: `uq_protocol_versions_project_number` |
| `origin` | text, not null | the six origins |
| `author_id` | uuid, null | FK `public.profiles.id` `ON DELETE RESTRICT`, name `protocol_versions_author_id_fkey`; index `ix_protocol_versions_author_id` |
| `note` | text, null | |
| `agent_connection_id` | uuid, null | a copy, no FK |
| `agent_name` | text, null | a copy, untrusted |
| `restored_from` | integer, null | |
| `protocol_revision` | integer, not null | counter at the time |
| `snapshot` | jsonb, not null | raw columns plus `picots_enabled` |
| `changed_fields` | text[], not null | registry keys |
| `created_at` | timestamptz, not null | server default `clock_timestamp()` |

CHECKs, passed by SHORT name: `number_positive` `number >= 1`; `origin` (the list); `note_len` `char_length(note) BETWEEN 1 AND 500`; `baseline_first` `(origin = 'baseline') = (number = 1)`; `author_shape` `(origin IN ('baseline', 'external')) = (author_id IS NULL)`; `agent_shape` `(origin = 'agent') = (agent_connection_id IS NOT NULL) AND (agent_name IS NULL OR origin = 'agent')`; `restored_shape` `(origin = 'restore') = (restored_from IS NOT NULL) AND (restored_from IS NULL OR restored_from < number)`.

- [ ] **Step 1: Write the failing tests** in `test_protocol_versions_table.py`. Helper `_insert(db, project_id, **over)` does a raw `INSERT`, defaulting to a valid `baseline` row number 1. Use `make_project` from `tests.integration.helpers.shared_fixtures`; run refused statements inside `db.begin_nested()`.

```python
@pytest.mark.parametrize("sql", [
    "UPDATE public.protocol_versions SET note = 'x' WHERE project_id = :p",
    "DELETE FROM public.protocol_versions WHERE project_id = :p",
], ids=["update", "delete"])
async def test_a_version_cannot_be_changed_even_by_the_owner_role(db_session, sql): ...
    # raises DBAPIError matching "protocol_versions is insert-only"; the row is still there, equal

async def test_deleting_the_project_removes_its_versions(db_session): ...
    # rows 1 (baseline) and 2 (edit); project_delete_service.delete_project_row(db, pid); count == 0

async def test_a_number_is_unique_per_project(db_session): ...
    # same number twice -> match "uq_protocol_versions_project_number"; number 1 in another project is fine

@pytest.mark.parametrize(("over", "constraint"), [
    ({"number": 2, "origin": "approved", "author_id": SEED.primary_profile},
     "ck_protocol_versions_origin"),
    ({"number": 2}, "ck_protocol_versions_baseline_first"),
    ({"author_id": SEED.primary_profile}, "ck_protocol_versions_author_shape"),
    ({"number": 2, "origin": "edit", "author_id": SEED.primary_profile, "note": "x" * 501},
     "ck_protocol_versions_note_len"),
    ({"number": 2, "origin": "agent", "author_id": SEED.primary_profile},
     "ck_protocol_versions_agent_shape"),
    ({"number": 2, "origin": "restore", "author_id": SEED.primary_profile},
     "ck_protocol_versions_restored_shape"),
])
async def test_shape_checks(db_session, over, constraint): ...

@pytest.mark.parametrize("role", ["authenticated", "anon"])
@pytest.mark.parametrize("privilege", ["SELECT", "INSERT", "UPDATE", "DELETE"])
async def test_clients_hold_no_privilege(db_session, role, privilege): ...  # has_table_privilege is False

async def test_policy_floor_denies_a_manager_even_with_select_granted(db_session): ...
    # copy the shape of test_agent_action_rls.test_policy_floor_denies_select_even_with_grant:
    # owner sees >= 1 row, a manager JWT with SELECT re-granted sees 0
```

  In `test_migration_roundtrip.py` set `expected_head = "0105_protocol_versions"` in `test_alembic_head_is_expected_revision`. It is the only pin of the head in the repo; the head line of `docs/reference/extraction-hitl-architecture.md` moves only for a migration that touches `extraction_*`, which this one does not. In the same file add `test_0105_protocol_versions_roundtrip`: at head the table exists, `relrowsecurity` is true, there is exactly one policy named `deny_all`, and `to_regprocedure('public.refuse_protocol_version_change()')` is not null; after `downgrade 0104_article_write_reviewer_rls` the table and the function are gone; re-upgrade restores the same state. Follow `test_0102_default_privileges_roundtrip`.

- [ ] **Step 2: Run them; they must fail**

Run: `cd "$WT/backend" && uv run pytest tests/integration/test_protocol_versions_table.py tests/integration/test_migration_roundtrip.py -k "protocol_version or expected_revision" -q` (no migration needed: the round trip uses its own scratch database)
Expected: FAIL, `relation "public.protocol_versions" does not exist`, and `Expected head revision '0105_protocol_versions'`.

- [ ] **Step 3: Write the model and the migration.** `revision = "0105_protocol_versions"`, `down_revision = "0104_article_write_reviewer_rls"`. Hand-written, docstring with the why: the 0081 `refuse_append_only_change` exempts the table owner, which is the role the backend uses, so it cannot make this table insert-only; a project delete must still cascade; `author_id` is RESTRICT because SET NULL would be an UPDATE, which the trigger refuses. RLS as in 0079: `ENABLE ROW LEVEL SECURITY`, policy `"deny_all" FOR ALL USING (false)`, `REVOKE ALL ... FROM "authenticated", "anon"`. The trigger function decides what the tests cannot show:

```sql
CREATE FUNCTION public.refuse_protocol_version_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- A project delete removes the parent first, then cascades here (0043).
  IF TG_OP = 'DELETE' AND NOT EXISTS (
       SELECT 1 FROM public.projects WHERE id = OLD.project_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'protocol_versions is insert-only' USING ERRCODE = '42501';
END $$;
```

  `REVOKE EXECUTE` on it `FROM PUBLIC`, `anon` and `authenticated`. Trigger `refuse_protocol_version_change BEFORE UPDATE OR DELETE ... FOR EACH ROW`. Downgrade drops the table, then the function.

- [ ] **Step 4: Regenerate the privilege manifest** inside one chain, then read the diff: only `protocol_versions` and `refuse_protocol_version_change()` appear, each with empty grants.

```bash
cd "$WT/backend" && bash -c '
  uv run alembic current 2>/dev/null | grep -q "^0104_" || exit 1
  trap "uv run alembic downgrade 0104_article_write_reviewer_rls; uv run alembic current" EXIT
  uv run alembic upgrade head && uv run python -m app.infrastructure.privileges regenerate'
```

- [ ] **Step 5: Run the tests**

Run: `CHAIN tests/integration/test_protocol_versions_table.py tests/integration/test_privilege_manifest.py tests/integration/test_migration_roundtrip.py tests/integration/test_project_delete_service.py -q`
Expected: PASS, `No new upgrade operations detected.`, final line `0104_article_write_reviewer_rls`.

- [ ] **Step 6: Commit** `feat(protocol): insert-only protocol_versions table`

---

### Task 2: The field registry and its pure rules

**Files:**
- Create: `backend/app/schemas/protocol.py`, `backend/app/services/protocol_fields.py`
- Modify: `backend/app/services/project_ai_context.py` (make four readers public), `backend/app/services/project_protocol.py`, `backend/app/services/project_setup_readiness.py`
- Test: `backend/tests/unit/test_protocol_fields.py`

**Interfaces:**
- Consumes: write bounds in `app.schemas.project_protocol` (`PicotsSlotsWrite`, `EligibilityCriteria`, `StudyDesign`, `ProtocolMetadata`); loose reads in `app.schemas.project_ai_context` (`PicotsSlots`, `EligibilityCriteriaRead`, `StudyDesignRead`).
- Produces, in `app.schemas.protocol`:
  - `ProtocolSection = Literal["question", "eligibility", "searches", "methods", "registration"]`
  - `ProtocolFieldKind = Literal["text", "list", "choice", "bool", "stage", "switch"]`
  - `ProtocolOrigin = Literal["edit", "ai_draft", "agent", "restore", "baseline", "external"]`
  - `ProtocolFieldValue = str | bool | list[str] | dict[str, str] | None`
  - `ProtocolMetadataRead`: the 36 keys of `ProtocolMetadata`, same defaults, no bounds
  - `ProtocolDocument`: `review_title`, `condition_studied`, `review_rationale`, `review_context`, `search_strategy`: `str`; `review_type: str | None`; `review_keywords: list[str]`; `picots: PicotsSlots`; `eligibility_criteria: EligibilityCriteriaRead`; `study_design: StudyDesignRead`; `protocol_metadata: ProtocolMetadataRead`; `picots_enabled: bool`
  - `ProtocolFieldsWrite`: the same twelve names, all optional to send, `extra="forbid"`; texts and lists refuse null; `review_type: ReviewTypeValue | None`; nested values use the write bounds
- Produces, in `app.services.protocol_fields`:
  - `@dataclass(frozen=True, slots=True) class ProtocolField: key: str; section: ProtocolSection; kind: ProtocolFieldKind; column: str; path: tuple[str, ...] = ()`. Nothing else: the needed flag and the label key belong to slice `document`
  - `PROTOCOL_FIELDS: tuple[ProtocolField, ...]`, in the order of the table
  - `SNAPSHOT_COLUMNS: tuple[str, ...]` (the 11 `projects` columns)
  - `ELIGIBILITY_CHANGE_KEYS: frozenset[str]`: the 18 slot keys, `eligibility_criteria.inclusion`, `eligibility_criteria.exclusion`
  - `snapshot_of(project: Project) -> dict[str, Any]`: the 11 raw columns plus `"picots_enabled": bool`
  - `field_values(snapshot: Mapping[str, Any]) -> dict[str, ProtocolFieldValue]`
  - `changed_keys(before: Mapping[str, Any], after: Mapping[str, Any]) -> list[str]`, registry order
  - `submitted_values(fields: ProtocolFieldsWrite) -> dict[str, ProtocolFieldValue]`: only the leaves the caller set, in canonical form
  - `merged_columns(snapshot: Mapping[str, Any], edits: Mapping[str, ProtocolFieldValue]) -> dict[str, Any]`: whole new column values, only for touched columns, never the switch
  - `document_of(snapshot: Mapping[str, Any]) -> ProtocolDocument`
- Produces, moved: `picots_switch_on(settings: Any) -> bool` now lives in `app.services.project_protocol` (update both importers). In `project_ai_context` rename `_slots_payload`, `_eligibility_payload`, `_study_design_payload`, `_string_list` to the same names without the underscore.

**The registry.** The key is the path in `ProtocolDocument`.

| Section | Keys (kind `text` unless said) |
|---|---|
| question | `review_title`, `protocol_metadata.review_question`, `review_type` (choice), `condition_studied`, `review_rationale`, `review_keywords` (list), `protocol_metadata.check_similar`, `protocol_metadata.original_language_title`, `protocol_metadata.is_living_review` (bool) |
| eligibility | `picots.<slot>.description`, `picots.<slot>.inclusion` (list), `picots.<slot>.exclusion` (list) for `population`, `index_models`, `comparator_models`, `outcomes`, `timing`, `setting_and_intended_use`; `eligibility_criteria.inclusion` (list), `.exclusion` (list), `.notes`; `study_design.types` (list), `.notes`; `review_context`; `protocol_metadata.study_date_restrictions`; `protocol_metadata.additional_outcomes`; `picots_enabled` (switch) |
| searches | `protocol_metadata.` `databases` (list), `search_date_from`, `search_date_to`, `language_restrictions`, `other_id_methods`, `unpublished_studies`; `search_strategy`; `protocol_metadata.published_search_url` |
| methods | `protocol_metadata.` `screening_plan`, `data_extraction_plan`, `rob_plan`, `data_synthesis_strategy`, `subgroups`, `reporting_bias`, `certainty` |
| registration | `protocol_metadata.` `review_stage` (stage), `start_date`, `completion_date`, `review_status` (choice), `publication_plans`, `named_contact`, `named_contact_email`, `organisational_affiliation`, `funding`, `conflicts_of_interest`, `country`, `registration_id`, `published_protocol_url`, `other_registration_details`, `same_author_existing_review`, `additional_info` |

67 fields: 9, 27, 8, 7 and 16 by section. Column of `picots.*` is `picots_config_ai_review`; of `picots_enabled`, `"settings"`.

**Canonical reading.** PICOTS, eligibility and study design go through the renamed readers. Other text: the stored string, anything else is `""` (so null equals empty). Lists: `string_list`. Bool: only `True` is true. Stage: the six phases, a missing or unknown phase is `"not_started"`. `review_status`: string or `""`. `review_type`: string or `None`.

- [ ] **Step 1: Write the failing tests** (no database; snapshots are plain dicts from a helper `_snap(**over)` whose defaults are what project creation stores: nulls, `[]`, `{}`, `review_type="interventional"`, `picots_enabled=True`)

```python
def test_registry_names_every_leaf_of_the_document_once():
    keys = [f.key for f in PROTOCOL_FIELDS]
    assert len(keys) == len(set(keys)) == 67
    assert set(keys) == set(field_values(_snap()))
    assert {k.removeprefix("protocol_metadata.") for k in keys
            if k.startswith("protocol_metadata.")} == set(ProtocolMetadata.model_fields)
    assert set(ProtocolMetadataRead.model_fields) == set(ProtocolMetadata.model_fields)
    assert set(ProtocolFieldsWrite.model_fields) == set(ProtocolDocument.model_fields)

def test_sections_hold_the_fields_of_the_spec_table():
    assert Counter(f.section for f in PROTOCOL_FIELDS) == {
        "question": 9, "eligibility": 27, "searches": 8, "methods": 7, "registration": 16}

@pytest.mark.parametrize(("before", "after"), [
    ({"review_title": None}, {"review_title": ""}),
    ({"picots_config_ai_review": None}, {"picots_config_ai_review": {}}),
    ({"picots_config_ai_review": {"population": "Adults"}},
     {"picots_config_ai_review": {"population": {"description": "Adults", "inclusion": [], "exclusion": []}}}),
    ({"picots_config_ai_review": {"timing": {"prediction_moment": "admission", "prediction_horizon": ""}}},
     {"picots_config_ai_review": {"timing": {"description": "admission"}}}),
    ({"eligibility_criteria": {}},
     {"eligibility_criteria": {"inclusion": [], "exclusion": None, "notes": ""}}),
    ({"protocol_metadata": {}}, {"protocol_metadata": ProtocolMetadata().model_dump()}),
])
def test_legacy_and_canonical_shapes_are_equal(before, after):
    assert changed_keys(_snap(**before), _snap(**after)) == []

def test_changed_keys_name_the_field_not_the_column(): ...
    # adding an outcomes exclusion and flipping the switch ->
    # ["picots.outcomes.exclusion", "picots_enabled"]

def test_submitted_values_hold_only_what_was_sent():
    fields = ProtocolFieldsWrite.model_validate(
        {"picots": {"population": {"inclusion": ["Adults", " "]}}, "protocol_metadata": {"funding": "CNPq"}})
    assert submitted_values(fields) == {
        "picots.population.inclusion": ["Adults"], "protocol_metadata.funding": "CNPq"}

def test_merging_one_slot_keeps_the_others_as_stored(): ...
    # stored timing is the nested legacy pair and population the bare string "Adults";
    # edits {"picots.population.inclusion": ["ICU"]} -> the column has
    # population == {"description": "Adults", "inclusion": ["ICU"], "exclusion": []}
    # and timing is the untouched legacy object

def test_merged_columns_touch_only_named_columns(): ...
    # edits {"protocol_metadata.funding": "CNPq"} -> keys == {"protocol_metadata"}, other metadata kept

def test_document_accepts_text_over_the_write_bound(): ...
    # stored funding of 5000 characters -> document_of(...) returns all 5000

@pytest.mark.parametrize("body", [{"name": "x"}, {"review_keywords": None}, {"picots": {"population": {"x": 1}}},
                                  {"protocol_metadata": {"funding": "x" * 2001}}])
def test_write_model_refuses(body): ...  # ValidationError
```

- [ ] **Step 2: Run** `cd "$WT/backend" && uv run pytest tests/unit/test_protocol_fields.py -q`. Expected: FAIL, `No module named 'app.schemas.protocol'`.
- [ ] **Step 3: Implement.** `submitted_values` uses `model_dump(exclude_unset=True)`, lays it over an empty snapshot, reads it with `field_values`, and keeps only the keys that were set. `merged_columns` starts a PICOTS column from the stored mapping and replaces only the touched slots; the other JSON columns are rewritten whole in canonical form.
- [ ] **Step 4: Run** `uv run pytest tests/unit/test_protocol_fields.py tests/unit/test_project_ai_context.py tests/unit/test_protocol_exclusion_reasons.py tests/unit/test_project_registration.py -q`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(protocol): one registry of protocol fields`

---

### Task 3: One version per write, for the four existing writers

**Files:**
- Create: `backend/app/repositories/protocol_version_repository.py`, `backend/app/services/protocol_version_service.py`
- Modify: `backend/app/services/project_protocol.py`, `project_ai_context.py`, `project_details_service.py`, `pat_service.py`; `backend/app/models/project.py` (the comment on `protocol_revision` names `bump_protocol_revision`: name `write_project_columns`); `backend/app/api/v1/endpoints/ai_context.py`, `project_details.py`; `backend/app/api/mcp/audit.py`, `tools/review_question.py`, `tools/project_details.py`; `backend/app/schemas/mcp_review_question.py`, `mcp_project_details.py`; `docs/how-to/connect-an-ai-agent.md`
- Create for tests: `backend/tests/integration/helpers/committed_project.py`: move the fixtures `session_factory` and `project_id` and the helper `_race` (renamed `race`) out of `test_project_settings_writer_concurrency.py`, which then imports them
- Test: `backend/tests/integration/test_protocol_version_cut.py` (new); the existing `test_project_protocol_revision.py`, `test_ai_context_endpoints.py`, `test_project_details_api.py`, `test_project_settings_writer_concurrency.py`, `mcp/test_mcp_review_question.py`, `mcp/test_mcp_update_project_details.py`, `mcp/test_mcp_result_shape.py`; units `test_ai_context_endpoints_unit.py`, `test_project_details_endpoint_unit.py`

**Interfaces:**
- Consumes: Task 1 `ProtocolVersion`; Task 2 `snapshot_of(project)`, `changed_keys(before, after)`, `ProtocolOrigin`, `picots_switch_on`.
- Produces, `app.services.project_protocol` (replaces `bump_protocol_revision` and `PROTOCOL_DETAIL_KEYS`, both deleted):
  - `COUNTER_COLUMNS = frozenset({"picots_config_ai_review", "eligibility_criteria", "study_design", "review_type"})`
  - `async def write_project_columns(db: AsyncSession, project: Project, *, columns: Mapping[str, Any], picots_enabled: bool | None = None) -> None`
- Produces, `ProtocolVersionRepository(db)`:
  - `latest(project_id: UUID) -> ProtocolVersion | None`; `latest_number(project_id: UUID) -> int | None`; `add(version: ProtocolVersion) -> None` (flush)
- Produces, `app.services.protocol_version_service`:
  - `@dataclass(frozen=True, slots=True) class VersionActor: user_id: UUID; origin: ProtocolOrigin = "edit"; agent_connection_id: UUID | None = None; agent_name: str | None = None`
  - `async def versioned_write(db: AsyncSession, project_id: UUID, *, actor: VersionActor, write: Callable[[], Awaitable[T]], note: str | None = None, restored_from: int | None = None) -> T`
  - `async def latest_version_number(db: AsyncSession, project_id: UUID) -> int | None`
- Produces: `pat_service.credential_name(db: AsyncSession, token_id: UUID) -> str | None`; `app.api.mcp.audit.agent_actor(db: AsyncSession) -> VersionActor` (origin `agent`, from `current_principal()`); test helpers `session_factory`, `project_id`, `race(session_factory, first, second)` in `tests.integration.helpers.committed_project`; `version: int | None` on `McpReviewQuestion` and `UpdateProjectDetailsResult`.

**The rule of `versioned_write`.** (1) `ProjectRepository.lock_for_update`; a missing project just runs `write()`, which raises its own error. (2) `before = snapshot_of(project)` and its counter. (3) `result = await write()`; the writer has flushed. (4) `after = snapshot_of(project)`; if `changed_keys(before, after)` is empty, return: nothing is inserted, not even a starting point. (5) No version yet: insert number 1, `baseline`, `before`, no author. Else, if `before` differs from the latest snapshot: insert it as `external`, no author. Both carry the counter as it was before. (6) Insert the actor's version with the counter as it is now. It is called once per transaction, by the outermost service or handler; writers never call it.

**The trap in `write_project_columns`.** `update_settings_key` re-reads the locked row and discards unflushed assignments. So: compare old and new first, write the switch first, then assign columns, then add one to the counter if a `COUNTER_COLUMNS` value or the switch really changed, then flush. `set_ai_context` and `update_details` keep their preconditions and return values and hand their tail to it. `update_details` also drops its inline `SELECT ... FOR UPDATE` for `ProjectRepository(db).lock_for_update(project_id)`, the same lock.

- [ ] **Step 1: Write the failing tests** in `test_protocol_version_cut.py`. Each uses a fresh `make_project(db_session)` and reads versions with `_versions(db, pid)` (ordered dicts of all columns).

```python
async def test_first_change_keeps_the_stored_protocol_as_the_starting_point(db_session): ...
    # seed criteria with raw SQL; PUT /ai-context changes them.
    # origins == ["baseline", "edit"]; [0].snapshot has the seeded raw columns, author_id None,
    # changed_fields == []; [1].author_id == SEED.primary_profile,
    # changed_fields == ["eligibility_criteria.inclusion"]

@pytest.mark.parametrize("surface", ["put_ai_context", "patch_details", "mcp_set_review_question",
                                     "mcp_update_project_details"])
async def test_each_surface_makes_one_version(surface, ...): ...
    # after an initial change, one more write adds exactly 1 row; the mcp ones have origin "agent",
    # agent_connection_id == the PAT id and agent_name == the PAT name; the REST ones "edit" and null

async def test_ai_context_with_question_and_switch_is_one_version_and_one_count(db_session): ...
    # changed_fields == ["picots.population.description", "picots_enabled"]; counter + 1

@pytest.mark.parametrize("fields", [{"name": "New"}, {"description": "New"}, {"review_title": "Same"}])
async def test_no_version_when_the_protocol_did_not_change(fields, ...): ...  # zero rows, baseline included

async def test_resaving_a_legacy_row_in_canonical_form_makes_no_version(db_session): ...
    # stored timing is nested, population a bare string; PUT the canonical equivalent -> 0 rows

async def test_a_real_change_on_a_legacy_row_is_not_lost(db_session): ...
    # -> ["baseline", "edit"]; baseline.snapshot["picots_config_ai_review"] equals the legacy object

async def test_a_change_made_outside_is_kept_first(db_session): ...
    # version 2 exists; raw SQL sets review_rationale; PATCH funding ->
    # origins[2:] == ["external", "edit"]; external author_id None, changed_fields == ["review_rationale"]

async def test_a_funding_edit_leaves_the_counter_and_the_prompt(db_session): ...
    # population "Adults", inclusion ["ICU"]; before and after the PATCH:
    # build_review_question(...).text == "- Population: Adults\n  Include: ICU"
    # one new version; protocol_revision unchanged on the project and equal on the version

async def test_a_refused_write_leaves_no_version(db_session): ...  # stale expected_revision -> 409, 0 rows

async def test_two_writers_get_consecutive_numbers(session_factory, project_id): ...
    # race(...) from helpers.committed_project, one PATCH-like and one PUT-like write: numbers == [1, 2, 3]
```

- [ ] **Step 2: Write the failing MCP and handler assertions.** `set_review_question` and `update_project_details` return `version == 2` on a first change; `get_review_question` returns `version is None` before any and the same number after; a repeated identical `set_review_question` returns the same `version`; a name-only edit on an unversioned project returns `None`. Add `"version": None` to the exact-body assertion of `test_applied_edit_returns_before_after_and_writes_one_row`. A `STALE_VALUE` refusal's `current` has no `version` key (the refusal shape is unchanged). Output schemas: add `"version"` to the exact property set in `test_update_project_details_is_a_non_destructive_write`; no such set exists for the review question, so in `test_mcp_review_question.py::test_tool_annotations` assert `"version" in tool.output_schema["properties"]` for both of its tools. Handlers: in `test_ai_context_endpoints_unit.py` and `test_project_details_endpoint_unit.py` patch `versioned_write` in the endpoint module with a pass-through that awaits `write()`, and assert the actor's `user_id` is the caller and `origin == "edit"`.

- [ ] **Step 3: Run** `CHAIN tests/integration/test_protocol_version_cut.py tests/integration/mcp/test_mcp_review_question.py tests/integration/mcp/test_mcp_update_project_details.py tests/unit/test_ai_context_endpoints_unit.py tests/unit/test_project_details_endpoint_unit.py -q`. Expected: FAIL for the new tests only: 0 versions found, no `version` key, and the endpoint module has no attribute `versioned_write`.
- [ ] **Step 4: Implement the repository, `write_project_columns` and `versioned_write`.** Move `set_ai_context` and `update_details` onto `write_project_columns`. Trim the note; blank is null.
- [ ] **Step 5: Wire the callers.** Endpoints: `versioned_write(db, project_id, actor=VersionActor(user_id=...), write=lambda: set_ai_context(...))`, inside the existing `try`, before the commit; rename `_manager` to `manager` in `update_ai_context`. MCP tools: same, with `actor=await agent_actor(db)`, inside `_apply`'s `try`, so a refusal rolls the version back; look the writer up at call time (tests monkeypatch it). `get_review_question_view` fills `version` from the repository; `update_project_details` reads `latest_version_number` before its commit. Exclude `version` from the stale `current` dump.
- [ ] **Step 6: Update `docs/how-to/connect-an-ai-agent.md`:** under "What edits look like", say that every applied protocol edit becomes a version a manager can restore, marked as written by an AI agent with the connection's name; that both tools and `get_review_question` return `version` (null while none exists); that `version` is not a precondition and `revision` keeps its meaning. Set `last_reviewed: 2026-12-22`.
- [ ] **Step 7: Run**

`CHAIN tests/integration/test_protocol_version_cut.py tests/integration/test_project_protocol_revision.py tests/integration/test_ai_context_endpoints.py tests/integration/test_project_details_api.py tests/integration/test_project_settings_writer_concurrency.py tests/integration/mcp tests/unit/test_ai_context_endpoints_unit.py tests/unit/test_project_details_endpoint_unit.py tests/unit/test_project_ai_context.py -q`
Expected: PASS. `test_project_protocol_revision.py` passes without edits: that proves the counter rule did not move.

- [ ] **Step 8: Commit** `feat(protocol): every protocol write leaves a version`

---

### Task 4: Reading the protocol page

**Files:**
- Create: `backend/app/services/protocol_history.py`, `backend/app/services/protocol_page_service.py`, `backend/app/api/v1/endpoints/project_protocol.py`
- Modify: `backend/app/schemas/protocol.py`, `backend/app/repositories/protocol_version_repository.py`, `backend/app/api/v1/router.py` (prefix `/projects`, tag `projects`), generated API types
- Test: `backend/tests/unit/test_protocol_history.py`, `backend/tests/integration/test_protocol_page_read.py`, `backend/tests/unit/test_project_protocol_endpoint_unit.py`

**Interfaces:**
- Consumes: `PROTOCOL_FIELDS`, `ProtocolField` (`.key`, `.kind`), `snapshot_of`, `field_values`, `changed_keys`, `document_of` (from `app.services.protocol_fields`); `ProtocolVersionRepository.latest`; `labels_for(review_type)` and `review_question_of(project).text` from `app.services.project_ai_context`; `is_project_manager`, `require_project_scope` from `app.api.deps.security`.
- Produces:
  - Repository: `@dataclass(frozen=True, slots=True) class VersionFacts: number: int; origin: str; restored_from: int | None; changed_fields: list[str]; created_at: datetime` and `facts(project_id: UUID) -> list[VersionFacts]`, ascending, without loading snapshots
  - `protocol_history`: `field_origins(history: Sequence[VersionFacts]) -> dict[str, Literal["person", "ai"]]`; `ai_marked_fields(history, stale: Collection[str]) -> list[str]`; `field_is_empty(field: ProtocolField, value: ProtocolFieldValue, *, was_set: bool) -> bool`; `protocol_is_empty(values: Mapping[str, ProtocolFieldValue], history: Sequence[VersionFacts]) -> bool`
  - `protocol_page_service`: `@dataclass(frozen=True, slots=True) class LiveState: project: Project; snapshot: dict[str, Any]; latest: ProtocolVersion | None; history: list[VersionFacts]; base_version: int`; `async def live_state(db, project_id: UUID) -> LiveState` (raises `NotFoundError("Project")`); `async def read_protocol(db, project_id: UUID, *, can_edit: bool) -> ProtocolRead`
  - Schema: `ProtocolRead(document: ProtocolDocument, version: int | None, base_version: int, revision: int, can_edit: bool, is_empty: bool, ai_fields: list[str], labels: dict[str, str], preview: str | None)`. No field catalogue: slice `document` publishes it with the needed flag
  - Route: `GET /api/v1/projects/{project_id}/protocol` → 200 `ApiResponse[ProtocolRead]`; 403 for an outsider or a missing project. Handler `read_project_protocol`.

**Rules.**
- `base_version`: 1 when no version exists; the latest number when the live row equals the latest snapshot; latest + 1 when it does not (that state gets this number at the next cut).
- Origins fold over the history in order: `baseline` and `external` remove their changed keys; `edit` sets `person`; `ai_draft` and `agent` set `ai`; `restore` replaces the whole state with the one after version `restored_from`.
- `ai_fields`: keys whose origin is `ai`, except the switch and except keys where the live row differs from the latest version (`stale`).
- Empty: text and lists by content (whitespace is empty); choice, bool and stage are empty unless `was_set` (an origin exists) and the value is not `None` or `""`; the switch is always empty.
- **Read order matters:** read the latest version and the facts BEFORE the project row, and the row with `populate_existing`. The other order can hand out the number of a state the user was not shown.

- [ ] **Step 1: Write the failing unit tests** in `test_protocol_history.py` with a helper `_v(number, origin, changed, restored_from=None)`.

```python
def test_a_mark_appears_with_ai_and_goes_with_a_person():
    h = [_v(1, "baseline", []), _v(2, "ai_draft", ["review_title", "condition_studied"]),
         _v(3, "edit", ["review_title"])]
    assert ai_marked_fields(h, stale=()) == ["condition_studied"]

def test_an_agent_write_marks_and_an_outside_change_clears(): ...
def test_a_restore_brings_back_the_marks_of_that_version(): ...
    # 1 baseline, 2 agent [review_title], 3 edit [review_title], 4 restore of 2 -> ["review_title"]
def test_a_field_changed_live_has_no_mark(): ...      # stale={"review_title"} -> []
def test_the_switch_never_carries_a_mark(): ...       # agent flips picots_enabled -> []

@pytest.mark.parametrize(("over", "history", "empty"), [
    ({}, [], True),
    ({"review_type": "diagnostic"}, [], True),
    ({"review_type": "diagnostic"}, [_v(1, "baseline", []), _v(2, "edit", ["review_type"])], False),
    ({"review_type": "diagnostic"}, [_v(1, "baseline", []), _v(2, "external", ["review_type"])], True),
    ({"picots_enabled": False}, [_v(1, "baseline", []), _v(2, "edit", ["picots_enabled"])], True),
    ({"review_rationale": "   "}, [], True),
    ({"review_keywords": ["sepsis"]}, [], False),
    ({"picots_config_ai_review": {"timing": {"exclusion": ["day case"]}}}, [], False),
])
def test_protocol_is_empty(over, history, empty): ...
```

- [ ] **Step 2: Write the failing integration tests** in `test_protocol_page_read.py`, with `client_as` (`tests.integration.helpers.engine_setup`) and `add_member` (`helpers.screening_fixtures`).

```python
async def test_a_new_project_reads_as_empty(...): ...
    # version None, base_version 1, is_empty True, ai_fields [], preview None, can_edit True
@pytest.mark.parametrize("role", ["reviewer", "consensus", "viewer"])
async def test_every_member_reads_and_cannot_edit(role, ...): ...   # 200, can_edit False
async def test_an_outsider_gets_403_and_no_data(...): ...           # same status for a random project id
async def test_labels_and_preview_match_ai_context(...): ...        # equal to GET /ai-context; preview literal
async def test_an_uncaptured_outside_change_is_shown_with_the_next_number(...): ...
    # version 2 stored, raw SQL edit -> version == 2, base_version == 3, document shows the new value
async def test_an_agent_write_is_marked(...): ...
    # versioned_write with an agent actor sets review_title -> ai_fields == ["review_title"]

async def test_a_save_landing_during_the_read_never_pairs_old_text_with_its_number(
    session_factory, project_id, monkeypatch): ...
    # committed_project fixtures; version 2 has review_title "A". On the reading session, wrap
    # execute: right after its FIRST statement returns, once, another session saves "B" through
    # versioned_write(update_details) and commits (version 3). Then live_state(reader, project_id):
    #   base_version == 3 and snapshot["review_title"] == "B"
    # With the project read first it would be base_version 4 with "A": the test must fail then.
```

- [ ] **Step 3: Write the failing handler test** in `test_project_protocol_endpoint_unit.py`: `read_project_protocol` passes `can_edit` from `is_project_manager` (true and false cases) and returns the envelope with the `trace_id`.

- [ ] **Step 4: Run** `cd "$WT/backend" && uv run pytest tests/unit/test_protocol_history.py tests/unit/test_project_protocol_endpoint_unit.py -q` → FAIL, no module `protocol_history` and no `project_protocol` endpoint; and `CHAIN tests/integration/test_protocol_page_read.py -q` → FAIL: the module imports `live_state`, which does not exist.
- [ ] **Step 5: Implement**, then run `npm run generate:api-types`. Mutation check: swap the two reads in `live_state`, see the interleaving test fail, swap back.
- [ ] **Step 6: Run** `CHAIN tests/unit/test_protocol_history.py tests/unit/test_project_protocol_endpoint_unit.py tests/integration/test_protocol_page_read.py -q`. Expected: PASS.
- [ ] **Step 7: Commit** `feat(protocol): read the whole protocol in one call`

---

### Task 5: Saving the page, with a field-level merge

**Files:**
- Create: `backend/app/utils/nul.py`
- Modify: `backend/app/api/mcp/errors.py`, `backend/app/schemas/protocol.py`, `backend/app/services/protocol_page_service.py`, `backend/app/services/protocol_version_service.py` (guard), `backend/app/api/v1/endpoints/project_protocol.py`, `backend/AGENTS.md`, generated API types
- Test: `backend/tests/integration/test_protocol_page_save.py` (new), `backend/tests/unit/test_nul.py` (new), `backend/tests/unit/test_project_protocol_endpoint_unit.py`

**Interfaces:**
- Consumes: test helpers `session_factory`, `project_id`, `race` from `tests.integration.helpers.committed_project`; `live_state(db, project_id) -> LiveState` (`.project`, `.snapshot`, `.latest`, `.base_version`), `read_protocol(db, project_id, *, can_edit)`; `versioned_write(db, project_id, *, actor, write, note=None, restored_from=None)`, `VersionActor(user_id=...)`; `write_project_columns(db, project, *, columns, picots_enabled=None)`; `submitted_values(fields)`, `field_values(snapshot)`, `merged_columns(snapshot, edits)`; `ProtocolFieldsWrite`, `ProtocolFieldValue`, `ProtocolRead`; `ProjectRepository(db).lock_for_update(project_id)`.
- Produces:
  - `app.utils.nul.nul_path(value: Any, path: tuple[str | int, ...] = ()) -> tuple[str | int, ...] | None`: `_nul_path` of `app/api/mcp/errors.py`, moved whole and renamed; `reject_nul` imports it. No second walker
  - `protocol_version_service.owned_protocol_version(db: AsyncSession, *, project_id: UUID, number: int) -> ProtocolVersion`: THE version-in-project guard; both columns in the WHERE clause; raises `NotFoundError("Protocol version")` (404), the same for missing and foreign
  - `protocol_page_service.ProtocolConflictError(AppError)`: `__init__(self, *, code: ProtocolRefusalCode, base_version: int, clashes: list[ProtocolClash])`, status 409
  - `protocol_page_service.save_protocol(db, project_id: UUID, *, user_id: UUID, base_version: int, fields: ProtocolFieldsWrite, note: str | None) -> ProtocolRead`
  - Schemas: `ProtocolSave(base_version: int = Field(ge=1), fields: ProtocolFieldsWrite, note: str | None = Field(default=None, max_length=500), keep: list[ProtocolClash] = Field(default_factory=list, max_length=67))` (no repeated key in `keep`; the NUL check covers it); `ProtocolRefusalCode(StrEnum)`: `FIELD_CLASH`, `STALE_VERSION`; `ProtocolClash(key: str, current: ProtocolFieldValue)`; `ProtocolRefusalDetails(base_version: int, clashes: list[ProtocolClash])`; `ProtocolRefusalError(code, message, details)`; `ProtocolRefusalResponse(ok: bool = False, error, trace_id: str | None = None)` (the shape of `ProjectDetailsRefusalResponse`)
  - Route: `PATCH /api/v1/projects/{project_id}/protocol` → 200 `ApiResponse[ProtocolRead]` (as stored, also when nothing changed); 403 not a manager, outsider or missing project; 409 `ProtocolRefusalResponse`; 422. Handler `save_project_protocol`.

**What `base_version` means.** The read returns the number the shown state has: 1 when no version exists yet, the latest number when the live row equals it, latest + 1 when the row was changed outside and not captured yet. The client echoes it.

**The merge.** All of it runs inside the `write` closure of `versioned_write`, so under the lock. Base values: if `base_version` is at most the latest number, the snapshot of that version (guard); if it equals `LiveState.base_version`, the live row; otherwise there is no base. For each submitted key, in this order:

| Test | Result |
|---|---|
| base known and mine equals base | not an edit, ignore |
| mine equals current | already so, ignore |
| base known and current equals base | apply |
| otherwise | clash |

Any clash raises `FIELD_CLASH` with every clashing key, its current value and the current `base_version`; nothing is written. "Keep mine" is the same fields sent again with the ORIGINAL `base_version` and `keep` = the clashes shown (key and the current value seen): a kept key that would clash is applied while its live value still equals the canonical form of `keep.current`, otherwise it clashes again with the newer value; a `keep` entry for a key that does not clash does nothing. The `base_version` in the 409 only tells the client its view is old (restore uses it); a refused save is never resent with it, because every field would then be compared with the newer state and a whole-document client would overwrite a colleague's other fields. Accepted edits become `merged_columns(...)`, plus `picots_enabled` when that key is among them, in ONE `write_project_columns` call.

- [ ] **Step 1: Write the failing tests** in `test_protocol_page_save.py` (helpers `_get(client, pid)`, `_save(client, pid, base, fields, note=None)`).

```python
async def test_a_save_touching_both_halves_is_one_version_and_one_count(...): ...
    # {"picots": {"population": {"description": "Adults"}}, "picots_enabled": False,
    #  "eligibility_criteria": {"inclusion": ["ICU"]}, "review_type": "diagnostic",
    #  "protocol_metadata": {"funding": "CNPq"}}, note "  First pass  "
    # -> 200; one "edit" row beside the baseline; note == "First pass"; protocol_revision + 1;
    #    every value read back, the switch included (update_settings_key must not drop the columns)
async def test_a_funding_only_save_leaves_the_counter(...): ...
async def test_an_unchanged_save_answers_200_and_makes_no_version(...): ...
async def test_two_managers_changing_different_fields_both_win(...): ...
    # both read base 1; A saves review_title, B saves condition_studied with base 1 -> 200, both stored
async def test_the_same_field_answers_a_clash_with_the_current_value(...): ...
    # B gets 409; error.code == "FIELD_CLASH"; details.clashes == [{"key": "review_title", "current": "A"}];
    # details.base_version == 2; the other field of B's request was not written; no new version
async def test_keep_mine_resends_with_the_original_base_and_the_clashes_seen(...): ...
    # A changes title and rationale; B sends the whole old document with its own title -> 409 on the
    # title only; B resends with keep=[that clash] and the original base -> 200, B's title AND A's rationale
async def test_a_kept_field_clashes_again_when_it_changed_after_the_refusal(...): ...
async def test_a_keep_for_a_key_that_does_not_clash_changes_nothing(...): ...
async def test_a_bad_keep_is_422(...): ...                               # repeated, unknown, more than 67
async def test_a_clash_beside_an_uncaptured_outside_change_makes_no_version(...): ...
    # no version row; the body's base_version is latest + 1
async def test_a_list_is_one_field(...): ...
    # both add a different population inclusion -> clash on "picots.population.inclusion"
async def test_inclusion_and_exclusion_of_one_slot_merge(...): ...
async def test_both_choosing_the_same_value_is_not_a_clash(...): ...    # no second version
async def test_sending_the_whole_document_keeps_the_other_managers_change(...): ...
    # B sends every field as loaded plus one edit; A changed another field -> 200, both kept
async def test_editing_a_field_changed_outside_after_reading_it_saves(...): ...
    # version 2, raw SQL sets review_title, GET (base 3), PATCH review_title base 3
    # -> 200; origins end ["external", "edit"]
async def test_an_unknown_base_never_overwrites(...): ...
    # base 99: a differing field -> 409; a field equal to the current value -> 200, no version
async def test_a_nul_character_is_refused(...): ...
    # in a text, in a list item and in the note -> 422 VALIDATION_ERROR, the message names the path
    # ("fields.picots.population.inclusion.0"), nothing stored
async def test_a_legacy_slot_nobody_touched_keeps_its_bytes(...): ...
    # nested timing stored; saving population leaves the raw timing object equal
@pytest.mark.parametrize("role", ["reviewer", "consensus", "viewer"])
async def test_only_a_manager_saves(role, ...): ...                     # 403, no version; an outsider too
async def test_concurrent_saves_wait_for_the_lock(session_factory, project_id): ...
    # race(...): different fields -> both stored, numbers 1, 2, 3;
    # the same field -> pytest.raises(ProtocolConflictError) around race, the first value stays
```

  In `test_nul.py`: `nul_path({"a": [{"b": "x\x00"}]}) == ("a", 0, "b")`, a NUL in a key is found, clean input gives `None`. In the endpoint unit file: `save_project_protocol` passes the caller as `user_id`, commits once, and does not commit or swallow a `ProtocolConflictError`.

- [ ] **Step 2: Run** `cd "$WT/backend" && uv run pytest tests/unit/test_nul.py tests/unit/test_project_protocol_endpoint_unit.py -q` → FAIL, no module `app.utils.nul`, no `save_project_protocol`; and `CHAIN tests/integration/test_protocol_page_save.py -q` → FAIL, `ProtocolConflictError` cannot be imported.
- [ ] **Step 3: Implement.** A `model_validator(mode="before")` on `ProtocolSave` calls `nul_path` and refuses a hit with "Strings must not contain the NUL character (U+0000): <dotted path>". Build the answer with `read_protocol(..., can_edit=True)` before the commit.
- [ ] **Step 4: `backend/AGENTS.md`.** In the Row-in-parent list add `protocol_version_service.owned_protocol_version` (a protocol version, by number, in its project). Add one bullet beside it: every write of a protocol column goes through `protocol_version_service.versioned_write`, once per transaction, with `project_protocol.write_project_columns` as the only column writer.
- [ ] **Step 5: Run** `npm run generate:api-types`, then `CHAIN tests/integration/test_protocol_page_save.py tests/integration/test_protocol_page_read.py tests/integration/test_protocol_version_cut.py tests/unit/test_nul.py tests/unit/test_mcp_errors.py tests/unit/test_project_protocol_endpoint_unit.py -q`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(protocol): one save for the page, merged field by field`

---

### Task 6: Listing, comparing and restoring versions

**Files:**
- Modify: `backend/app/schemas/protocol.py`, `backend/app/repositories/protocol_version_repository.py`, `backend/app/repositories/screening_repository.py`, `backend/app/services/protocol_version_service.py`, `backend/app/services/protocol_page_service.py`, `backend/app/services/protocol_fields.py`, `backend/app/api/v1/endpoints/project_protocol.py`, generated API types
- Test: `backend/tests/integration/test_protocol_versions_api.py` (new), `backend/tests/unit/test_project_protocol_endpoint_unit.py`

**Interfaces:**
- Consumes: test helpers `session_factory`, `project_id`, `race` from `tests.integration.helpers.committed_project`; `owned_protocol_version(db, *, project_id, number)`; `live_state`, `read_protocol`, `ProtocolConflictError(code=, base_version=, clashes=)`, `ProtocolRefusalResponse`; `versioned_write(..., restored_from=)`, `VersionActor(user_id=, origin="restore")`; `write_project_columns(db, project, *, columns, picots_enabled=None)`; `changed_keys`, `field_values`, `document_of`; `profile_names(db, ids)` from `app.services.profile_names`; SQL function `public.is_project_member(project_id, user_id)` through `func.public`, as `ProjectMemberRepository.count_reviewer_capable` does.
- Produces:
  - `ScreeningRepository.first_enrolled_at(*, project_id: UUID) -> datetime | None`: THE "screening has begun" rule, `min(enrolled_at)` over the project's assignments, any phase
  - `ProtocolVersionRepository.page(project_id: UUID, *, before: int | None, limit: int) -> list[ProtocolVersion]`: newest first, `snapshot` deferred
  - `protocol_fields.restored_columns(current: Mapping[str, Any], target: Mapping[str, Any]) -> dict[str, Any]`: the raw target value of each column that holds a changed field; never the switch
  - `protocol_version_service.list_versions(db, project_id: UUID, *, before: int | None, limit: int) -> ProtocolVersionPage`; `version_detail(db, project_id: UUID, number: int) -> ProtocolVersionDetail`
  - `protocol_page_service.restore_version(db, project_id: UUID, *, number: int, user_id: UUID, base_version: int) -> ProtocolRead`
  - Schemas: `ProtocolVersionRead(number, origin: ProtocolOrigin, author_id: UUID | None, author_name: str | None, author_is_member: bool, agent_connection_id: UUID | None, agent_name: str | None, note: str | None, restored_from: int | None, protocol_revision: int, changed_fields: list[str], created_at: datetime)`; `ProtocolVersionPage(items: list[ProtocolVersionRead], next_before: int | None, screening_began_at: datetime | None)`; `ProtocolFieldChange(key: str, before: ProtocolFieldValue, after: ProtocolFieldValue)`; `ProtocolVersionDetail(version: ProtocolVersionRead, document: ProtocolDocument, changes: list[ProtocolFieldChange])`; `ProtocolRestore(base_version: int = Field(ge=1))`

| Route under `/api/v1/projects/{project_id}/protocol` | Who | Answers |
|---|---|---|
| `GET /versions?before=<number>&limit=20` (`before` 1 to 2147483647, `limit` 1 to 100) | member | 200 `ProtocolVersionPage`; 403; 422 |
| `GET /versions/{number}` | member | 200 `ProtocolVersionDetail`; 403; 404; 422 |
| `POST /versions/{number}/restore`, body `ProtocolRestore` | manager | 200 `ProtocolRead`; 403; 404; 409 `STALE_VERSION`, empty `clashes`; 422 |

`{number}` is 1 to 2147483647 on both routes (`Path(ge=1, le=2147483647)`): the column is a 4-byte integer, and a larger value would be a 500. `base_version` is the number the page read returned (the latest version, or the next one while an outside change is not captured yet).

Handlers: `list_protocol_versions`, `read_protocol_version`, `restore_protocol_version`. Changes of version 1 are `[]`; numbers have no gaps, so the previous version is `number - 1`.

- [ ] **Step 1: Write the failing tests** in `test_protocol_versions_api.py`.

```python
async def test_the_list_is_newest_first_and_paged(...): ...
    # 5 versions, limit 2 -> [5, 4], next_before 4; before=4 -> [3, 2]; before=2 -> [1], next_before None
async def test_no_versions_yet_is_an_empty_page(...): ...
async def test_an_item_says_who_and_how(...): ...
    # edit: author_name, author_is_member True; agent: agent_name; baseline: author null, member False
async def test_an_author_who_left_is_still_named(...): ...
    # a second manager saves, their project_members row is deleted -> author_name kept, author_is_member False
async def test_the_detail_shows_what_changed(...): ...
    # changes == [{"key": "picots.outcomes.exclusion", "before": ["a"], "after": ["a", "b"]}]
async def test_a_version_of_another_project_is_not_found(...): ...
    # number 3 exists only in project B, the caller manages both -> 404 for GET and restore in A,
    # same error body as a number that exists nowhere
async def test_restore_brings_back_every_field_and_the_switch(...): ...
    # v2 sets one field of each section, a review type and the switch off; v3 changes all of them;
    # restore 2 -> document equal to v2's; new version origin "restore", restored_from 2, author the caller
async def test_restore_moves_the_counter_forward_never_back(...): ...
    # counter after == counter before + 1, not v2's value
async def test_restoring_only_funding_leaves_the_counter(...): ...
async def test_restore_writes_a_legacy_shape_as_it_was_stored(...): ...
    # baseline had nested timing; restore 1 -> raw column equal, and the prompt text equal to the first one
async def test_restore_brings_back_the_ai_marks(...): ...
    # agent v2, person v3, restore 2 -> ai_fields as after v2
async def test_restoring_the_current_content_makes_no_version(...): ...   # 200
async def test_restore_is_refused_when_someone_saved(...): ...
    # base_version one behind -> 409 "STALE_VERSION", details.base_version == current, nothing written
async def test_restore_keeps_an_outside_change_first(...): ...            # origins end ["external", "restore"]
async def test_the_page_says_when_screening_began(...): ...
    # enroll_articles with enrolled_at in two phases -> the earliest; null without enrolment
@pytest.mark.parametrize("role", ["reviewer", "consensus", "viewer"])
async def test_members_read_versions_and_cannot_restore(role, ...): ...   # 200, 200, 403; outsider 403 on all
async def test_a_before_past_the_integer_range_is_422(...): ...          # before=2147483648
async def test_a_number_past_the_integer_range_is_422(...): ...          # GET and restore, 2147483648
async def test_two_restores_at_once_the_second_is_refused(session_factory, project_id): ...
    # versions 1 to 3 committed; race(restore 1 with base 3, restore 2 with base 3): the second waits
    # for the lock, then pytest.raises(ProtocolConflictError) with code STALE_VERSION and
    # base_version 4; exactly one new version, restored_from 1
```

  In the endpoint unit file, one test per handler: arguments passed through, envelope, one commit for the restore and none for the reads.

- [ ] **Step 2: Run** `cd "$WT/backend" && uv run pytest tests/unit/test_project_protocol_endpoint_unit.py -q` → FAIL, no `list_protocol_versions`; and `CHAIN tests/integration/test_protocol_versions_api.py -q` → FAIL, `restore_version` cannot be imported.
- [ ] **Step 3: Implement.** Restore runs inside `versioned_write`: lock, `live_state`, refuse if `base_version` differs, then one `write_project_columns` with `restored_columns(...)` and the switch only when it differs. The version's `document` and `changes` come from snapshots, never from the live row. A restored null PICOTS column may be stored as JSON null: every reader treats both as empty.
- [ ] **Step 4: Run** `npm run generate:api-types`.
- [ ] **Step 5: Run** `CHAIN tests/integration/test_protocol_versions_api.py tests/integration/test_protocol_page_save.py tests/unit/test_project_protocol_endpoint_unit.py tests/unit/test_protocol_fields.py -q`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(protocol): list, compare and restore versions`

---

### Task 7: Eligibility changes after screening, the ADR and the gates

**Files:**
- Create: `docs/adr/0027-protocol-versions.md`
- Modify: `backend/app/schemas/reporting_methods.py`, `backend/app/services/reporting_methods_service.py`, `backend/app/services/protocol_history.py`, generated API types, `frontend/components/reporting/__tests__/MethodsView.test.tsx`, `frontend/components/reporting/__tests__/MethodsView.copyFailure.test.tsx`
- Test: `backend/tests/integration/test_reporting_methods.py`, `backend/tests/unit/test_reporting_methods_endpoint_unit.py`, `backend/tests/unit/test_protocol_history.py`

**Interfaces:**
- Consumes: `ProtocolVersionRepository(db).facts(project_id) -> list[VersionFacts]` (`.number`, `.origin`, `.changed_fields`, `.created_at`); `ScreeningRepository(db).first_enrolled_at(project_id=...)`; `ELIGIBILITY_CHANGE_KEYS` from `app.services.protocol_fields`.
- Produces:
  - `protocol_history.eligibility_changes_since(history: Sequence[VersionFacts], began: datetime) -> list[datetime]`: `created_at` of each version later than `began` whose `changed_fields` meet `ELIGIBILITY_CHANGE_KEYS`, oldest first
  - `MethodsEligibilityChanges(count: int, dates: list[datetime], recorded_from: datetime | None)`; `recorded_from` is when version 1 was made, null when there is none
  - `MethodsFactsRead.eligibility_changes_after_screening: MethodsEligibilityChanges | None`, null while screening has not begun

- [ ] **Step 1: Write the failing tests**

```python
# test_protocol_history.py
def test_only_criteria_and_slot_changes_after_the_start_count():
    # before the start: edit of a criterion. After it, one version each of: slot description,
    # general exclusion, study_design.types, eligibility_criteria.notes, review_type, funding,
    # restore changing "picots.timing.inclusion", two agent writes a minute apart, both of a criterion
    assert len(eligibility_changes_since(history, began)) == 5

# test_reporting_methods.py
async def test_eligibility_changes_are_null_before_screening(db_session): ...
async def test_eligibility_changes_after_screening_count_restores_not_funding(db_session): ...
    # save criteria (v2); enroll an article; save new criteria (v3); save funding (v4); restore 2 (v5)
    # -> count 2, dates == [v3.created_at, v5.created_at], recorded_from == v1.created_at
async def test_no_recorded_history_is_told_apart_from_no_change(db_session): ...
    # enrolled, never versioned -> {"count": 0, "dates": [], "recorded_from": None}
```

  In the endpoint unit test add `eligibility_changes_after_screening=None` to `MethodsFactsRead(...)`. The enrolment time defaults to `now()`, the start of the test transaction; pass `enrolled_at` explicitly, read from `clock_timestamp()` between the saves.

- [ ] **Step 2: Run** `CHAIN tests/unit/test_protocol_history.py tests/integration/test_reporting_methods.py tests/unit/test_reporting_methods_endpoint_unit.py -q`. Expected: FAIL, no `eligibility_changes_since`, a missing key, and in the unit test `response.data` without the new attribute (assert `response.data.eligibility_changes_after_screening is None`).
- [ ] **Step 3: Implement**, then `npm run generate:api-types` and add `eligibility_changes_after_screening: null` to the two frontend mocks. The Methods sentence itself belongs to slice `connect`; `recorded_from` later than the start of screening is what lets it say that earlier changes were not recorded.
- [ ] **Step 4: Write ADR 0027** (`status: accepted`, `adr_number: '0027'`, the headings of ADR 0026). Decision: versions are raw snapshots in an insert-only table; numbering is separate from `protocol_revision`, because AI runs and calibration are keyed by the counter and a funding edit must not restart them; no approval step, because a restore is cheaper than a confirmation nobody reads, and history says what happened, never "approved"; the starting point is made at the next change; an outside change is kept under its own origin; the marks are derived. Considered: a git-like diff store; versions inside `agent_actions`; one shared counter. Consequences: the owner role cannot edit history; a profile with versions cannot be deleted; storage grows by one snapshot per save; Methods must say since when changes are recorded.
- [ ] **Step 5: Run every gate**

```bash
cd "$WT" && npm run generate:api-types && git diff --exit-code frontend/types/api   # after committing them
npm run typecheck && npx vitest run frontend/components/reporting frontend/lib/reporting
bash scripts/fitness/run_all.sh && bash scripts/docs/check-frontmatter.sh
npx -y cspell@8.17.5 --config .github/cspell.json docs/adr/0027-protocol-versions.md docs/how-to/connect-an-ai-agent.md
cd backend && uv run ruff check . && uv run ruff format --check .
uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec
```

  Then the whole backend suite as `CHAIN tests -q`, in the background. Expected: all green, vulture baseline unchanged or smaller, the DB back at 0104. `docs/reference/extraction-hitl-architecture.md` is not edited: 0105 touches no `extraction_*` table.

- [ ] **Step 6: Commit** `feat(reporting): eligibility changes after screening began`

---

## Spec section 9, `versions` rows → tests

| Must be shown | Test (file under `backend/tests/integration/` unless said) |
|---|---|
| One version per page save touching both halves | `test_protocol_page_save.py::test_a_save_touching_both_halves_is_one_version_and_one_count` |
| One per MCP write and per REST write | `test_protocol_version_cut.py::test_each_surface_makes_one_version` |
| None for an unchanged, name-only or description-only save | `test_protocol_version_cut.py::test_no_version_when_the_protocol_did_not_change`; `test_protocol_page_save.py::test_an_unchanged_save_answers_200_and_makes_no_version` |
| None lost for a legacy-shaped row | `test_protocol_version_cut.py::test_a_real_change_on_a_legacy_row_is_not_lost`, `::test_resaving_a_legacy_row_in_canonical_form_makes_no_version` |
| A change made outside is kept before the next version | `test_protocol_version_cut.py::test_a_change_made_outside_is_kept_first`; `test_protocol_versions_api.py::test_restore_keeps_an_outside_change_first` |
| The first version of an existing project is its stored protocol | `test_protocol_version_cut.py::test_first_change_keeps_the_stored_protocol_as_the_starting_point` |
| A funding edit makes a version and leaves the counter | `test_protocol_version_cut.py::test_a_funding_edit_leaves_the_counter_and_the_prompt` |
| A criterion edit moves it once | `test_project_protocol_revision.py::test_details_eligibility_bumps_once`; `test_protocol_page_save.py::test_a_save_touching_both_halves_is_one_version_and_one_count` |
| Restore moves it forward, never back | `test_protocol_versions_api.py::test_restore_moves_the_counter_forward_never_back` |
| Restore brings back every field and the switch | `test_protocol_versions_api.py::test_restore_brings_back_every_field_and_the_switch` |
| Different fields merge | `test_protocol_page_save.py::test_two_managers_changing_different_fields_both_win`, `::test_concurrent_saves_wait_for_the_lock` |
| The same field answers a clash | `test_protocol_page_save.py::test_the_same_field_answers_a_clash_with_the_current_value` |
| Versions cannot be updated or deleted | `test_protocol_versions_table.py::test_a_version_cannot_be_changed_even_by_the_owner_role` |
| Another project's version is not found | `test_protocol_versions_api.py::test_a_version_of_another_project_is_not_found` |
| Manager writes; reviewer, consensus and viewer read; outsider nothing | `test_protocol_page_read.py::test_every_member_reads_and_cannot_edit`, `::test_an_outsider_gets_403_and_no_data`; `test_protocol_page_save.py::test_only_a_manager_saves`; `test_protocol_versions_api.py::test_members_read_versions_and_cannot_restore` |
| Prompt text of an unchanged protocol is byte-identical | `test_protocol_version_cut.py::test_a_funding_edit_leaves_the_counter_and_the_prompt`; `test_protocol_versions_api.py::test_restore_writes_a_legacy_shape_as_it_was_stored` |
| Changes after screening count criteria and slots only, restores included | `unit/test_protocol_history.py::test_only_criteria_and_slot_changes_after_the_start_count`; `test_reporting_methods.py::test_eligibility_changes_after_screening_count_restores_not_funding` |
