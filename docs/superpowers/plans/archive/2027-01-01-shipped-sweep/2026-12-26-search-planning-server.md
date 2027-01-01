---
status: shipped
last_reviewed: 2026-12-28
owner: '@raphaelfh'
shipped_on: 2026-12-27
---

# The protocol's query on the server (slice `server`) Implementation Plan

> **Archived: historical record, not the current state.** Shipped in #1179.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A manager's save freezes the working strategy into the protocol, and every place that asks "which query does the protocol hold" (the save, a read, runs, the search list, Word) gets one answer from one module.

**Architecture:** A new insert-only table keeps the strategies saved to the protocol. `services/search/protocol_query.py` finds a frozen or working query inside the protocol's text; `services/search/protocol_save.py` is the only writer, inside `versioned_write`. The page is not rebuilt here: this slice adds three endpoints that the later slices call, and changes only the row text of the search list in the browser.

**Tech Stack:** FastAPI, Pydantic 2.13, SQLAlchemy 2 async, Alembic, Postgres, Redis; React 19, TanStack Query, Vitest, MSW.

**Spec:** `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-26-search-planning-design.md`, R2 to R11 and the row `server` of section 5. R12 belongs to slice `titles`; the rest of section 4 to later slices.

## Global Constraints

- Starts before PR 1178 (screening, no migration) is merged: `dev` is merged again, and the API types regenerated, in Task 8. Migration number 0116 is announced to the other two sessions.
- `$WT` is the worktree root (branch `feat/search-planning-server`). Each shell is new, so every command starts with `. ~/.cache/prumo-planning.env && cd "$WT"` (or `"$WT/backend"`). Commands in the tasks omit it. Never print `backend/.env`. If `node_modules` is empty, run `npm ci --prefer-offline` once.
- **The local Supabase database is shared.** Tests and Alembic run only on `prumo_planning_private` (recipe below), with `pg` in front. Never `make db-fresh`, `make reset-db`, `alembic stamp`, nor a migration on the shared one.
- **No model call and no outside call in a test.** PubMed is `PubMedStub`, Redis `MemoryRedis`.
- **No text of a query, term, concept or question in a log, span, trace, exception text or URL.** Log ids, codes and counts. A 409 carries text in `details` only.
- **Lock order: project, then strategy.** No network call under a lock or in an open transaction.
- Protocol routes answer 403 to a stranger, search routes 404 ("Project not found").
- Every route has `@limiter.limit`, a typed `ApiResponse` and `responses=` descriptions; bodies refuse unknown keys. Each new handler has an integration test and a direct coroutine unit test through `__wrapped__`.
- A schema change runs `npm run generate:api-types` in the same task and commits `frontend/types/api/{openapi.json,schema.d.ts}`. After a merge of `dev`, regenerate them; never merge them by hand.
- Replaced code is deleted in the same task. No file above 800 lines; no baseline grows.
- Commits end with `Co-Authored-By: Claude Code <noreply@anthropic.com>` and never name a model. One PR to `dev`. Never bare `git stash`. Never run `scripts/fitness/run_all.sh` by hand.

**Files shared with the other sessions (tell them before Task 1):** `services/protocol_page_service.py`, `protocol_draft_{runner,service}.py`, `protocol_history.py`, `protocol_fields.py`, `protocol_word_{service,content}.py`, `repositories/protocol_version_repository.py`, `schemas/protocol.py`, `test_migration_roundtrip.py` (head pin), `privileges/manifest.json`, API types.

**Gates** (expected: exit 0, no `FAIL`). "Backend gates" is the first half, "Both gates" the whole:

```bash
make lint-backend
(cd backend && uv run python ../scripts/vulture_baseline.py --baseline .vulture_baseline --exec)
for c in scope_guards layered_arch api_response_envelope response_descriptions file_size protocol_boundary rls_coverage; do backend/.venv/bin/python scripts/fitness/check_$c.py || echo "FAIL $c"; done
# frontend
npm run typecheck && npm run lint && npx knip --no-tag-hints && npx knip --production --no-tag-hints
for c in copy_keys react_query_keys frontend_data_path ui_primitives button_scale file_size; do python3 scripts/fitness/check_$c.py || echo "FAIL $c"; done
```

Vulture ignores `@*router.*` handlers and excludes `app/schemas` and `app/models`, so an endpoint nobody calls yet is not a finding. It may name what a task produces for a later one: say so in the report, never add it to the baseline.

**Private database** (once, before Task 1; dropped in Task 8). Run it from inside this worktree:

```bash
mkdir -p ~/.cache && cat > ~/.cache/prumo-planning.env <<EOF
export WT="$(git rev-parse --show-toplevel)"
export PLANNING_DB=postgresql://postgres:postgres@127.0.0.1:54322/prumo_planning_private
# Both variables, or alembic writes to the shared database.
pg() { DATABASE_URL="\$PLANNING_DB" DIRECT_DATABASE_URL="\$PLANNING_DB" "\$@"; }
EOF
grep -c 'worktrees/search-planning-server"' ~/.cache/prumo-planning.env   # Expected: 1. Else it was run elsewhere: do it again.
. ~/.cache/prumo-planning.env && cd "$WT/backend" && uv run python - <<'PY'
import asyncio, asyncpg, os, pathlib
async def main():
    admin = await asyncpg.connect(os.environ["PLANNING_DB"].rsplit("/", 1)[0] + "/postgres")
    for sql in ("DROP DATABASE IF EXISTS prumo_planning_private WITH (FORCE)", "CREATE DATABASE prumo_planning_private"):
        await admin.execute(sql)
    own = await asyncpg.connect(os.environ["PLANNING_DB"])
    await own.execute(pathlib.Path("tests/integration/supabase_stub.sql").read_text())
asyncio.run(main())
PY
pg uv run alembic upgrade head && pg uv run alembic check   # Expected: "No new upgrade operations detected."
pg uv run python -m app.seed
```

`command not found: pg` means the first line is missing: add it, never run the command without `pg`. Tests that commit use `session_factory` with `throwaway_project`.

## Review Focus

1. **A colleague's text is overwritten without a word**: base Q, somebody typed T, a manager saves Q again, and the usual merge would read "not changed by the caller". Pinned by `test_a_text_typed_since_clashes_even_when_the_query_is_the_base` (Task 4).
2. **Notes and other databases' strategies around the query are lost.** Pinned by `test_only_the_query_block_changes` (Task 3) and `test_a_save_keeps_the_notes_and_the_other_strategy` (Task 4).
3. **A later prumo prints the same document differently, and the protocol's query can no longer run.** Pinned by `test_a_frozen_query_no_longer_printed_the_same_still_runs` (Task 5).
4. **The previous image cannot read a strategy saved during a deploy.** Pinned by `test_a_version_1_document_is_dumped_as_before` (Task 2).
5. **A short query stands inside a longer one, and a save rewrites half of the longer.** Pinned by `test_pick_query` (Task 3) and `test_a_restore_finds_the_longer_of_two_nested_queries` (Task 4).
6. **A save of the search part ends the AI's questions.** Pinned by `test_a_save_of_the_search_part_keeps_the_questions` (Task 7).

## How it behaves, and what we decide

- **Query block.** `block_of` counts whole-line occurrences; exactly one makes a block. A line end is `\n`, `\r\n` or the end of the text. A line break inside the query must match as it is.
- **Nested queries.** Among all candidates that have a block (the project's frozen rows and the working query), one whose block lies strictly inside another's is dropped; then the newest frozen row wins, else the working query. Without this, after a restore of `"asthma\nAND child"` a newer row `"asthma"` would win, and the next save would leave `AND child` behind.
- **After a save the resolver finds the saved row, always.** The new text is judged with Q as the newest candidate, which its row is once the save ends; so an older frozen query elsewhere in P is no obstacle, and only a longer one around Q is. If the text with the block replaced would not hold Q as one block (Q also stood beside the replaced block), or Q and the line after it complete an older, longer query, P counts as typed: `replace` writes Q, `append` writes P with Q added, null answers `STRATEGY_TEXT_TYPED`. `append` answers it too only when the added text would not hold Q as one block either (P already holds Q elsewhere).
- **A 422 never repeats a key the caller made up**, in message, details or log. Our own errors about `keep` or `fields` name a key only when it is a known protocol key, and count the others ("2 unknown fields"). What the body schema refuses keeps its place, with `*` for each name the schema does not declare (`body.fields.*: Extra inputs are not permitted`): `ProtocolSearchSave` does this itself, because the shared request-validation handler answers the place as it gets it. That handler and the answers of `PATCH /protocol` for `fields` do not change.
- **A request sent again after a lost answer**, with the old `base_version`, answers 200 and writes nothing: `value == current` is tested before a clash is looked for, and the block of the first save is found.
- **Order of refusals in a save:** 403; body 422; `keep` or `fields` outside the section 422; then under the locks `STRATEGY_CHANGED`, empty query 422, dates or languages sent with a concept strategy 422, `STRATEGY_TEXT_TYPED`, `FIELD_CLASH`. Nothing is written after a refusal.
- **When a row is added:** any save that changes the protocol; else only when the newest row has another `strategy_version`.
- **With a text strategy** a date or language the person sends wins over the clearing of R4.
- **`saved_at` and `saved_by_name`** are the frozen row's; null when the match is the working query, which nobody saved to the protocol. `written` is then rendered from the working document.
- **`protocol_version`** looks at `search_strategy` only: null while that field is stale, not when another field is. P blank gives the version that emptied it, or null.
- **`question_changed`** is true when a version after `protocol_version` changed `protocol_metadata.review_question` or a `picots.*` key; false when `protocol_version` is null or `origin` is not `saved`.
- **Unreadable documents (saved by a newer prumo).** A match needs only `query_text`, so the search list, a run and Word go on; the GET and the save answer 503.
- **The start box in the browser does not change in this slice.** `is_unstarted` is sent and not read: `is_empty` decides the box in five places that must change together (slice `place`), and changing `isStarting` alone would hide a protocol that holds only a search.

## Requests, answers, codes

All under `/api/v1/projects/{project_id}`, in the `ApiResponse` envelope.

**`POST /protocol/search`** (`project_protocol.py`, 30/minute, `require_project_manager`). `ProtocolSearchSave(ProtocolSave)`: `base_version`, `fields`, `note`, `keep` as there, plus `strategy_version: int` (1..`INT4_MAX`) and `placement: Literal["replace","append"] | None = None`; its two validators are in Task 4. 200 `ProtocolRead`. 403 stranger, viewer, reviewer. 409 `STRATEGY_CHANGED` (no details); 409 `STRATEGY_TEXT_TYPED` and `FIELD_CLASH`, both with `ProtocolRefusalDetails` (`base_version`, `clashes[{key, current}]`; the typed refusal has the one clash `search_strategy`). 422 as above. 503 unreadable document.

**`GET /search-strategy/protocol`** (`search_strategies.py`, 120/minute, member; stranger 404). 200 `ProtocolQueryRead`: `origin: "saved" | "typed" | "none"`; `query_text: str | None`, `strategy_version: int | None`, `document: StrategyDocument | None` (null unless `saved`); `saved_at: datetime | None`, `saved_by_name: str | None`; `written: ProtocolLimitFields | None` (`search_date_from`, `search_date_to`, `language_restrictions`, each `str | None`); `databases: list[str]`; `protocol_text: str` (P, `""` when blank); `protocol_version: int | None`; `question_changed: bool`. 503 when the working strategy or the matched document cannot be read.

**`POST /search-strategy/concept-counts`** (`search_strategies.py`, 60/minute, reviewer; stranger 404, viewer 403). Body `{strategy_version: 1..INT4_MAX, concept_id: ConceptId}`. 200 `ConceptCounts {count: int | None, without: int | None}`. 409 `STRATEGY_CHANGED`; 422 unknown concept, concept without terms, text strategy; 429 quota.

**Changed reads, each new field optional in the generated type** (`default_factory`, the pattern of `ProtocolRead.marks`): `StrategyRead.protocol_fields: ProtocolLimitFields | None`, `ProtocolRead.is_unstarted: bool | None`, `SearchListRead.compared_with: Literal["protocol","working"] | None`. `SearchRow.strategy` keeps its values `current` and `earlier`: an old browser reads them.

## Deploy order and mixed versions

The web image migrates at boot. Then: an old web or worker ignores the table and the snapshot's `protocol_version`; an old browser reads the same row values; a new browser with an old web gets no `compared_with` and says "the strategy in Search", which is what that web compared with. A version 2 document answers 503 on an old web; nothing in this slice's UI writes `peer_review`. Rolling back the image past 0116 exits at boot: roll forward (`docs/reference/deployment.md`, Rollback).

## Requirement map

| "Must be proved" (spec section 5, `server`) | Test (task) |
|---|---|
| every R3 case | `test_protocol_text_after`, `test_pick_query` (3), `test_where_the_query_goes`, `test_a_working_query_that_holds_the_saved_one`, `test_an_older_query_elsewhere_is_no_obstacle`, `test_a_save_never_completes_an_older_query` (4) |
| a note and another database's strategy around the query | `test_only_the_query_block_changes` (3), `test_a_save_keeps_the_notes_and_the_other_strategy` (4) |
| R4 kept, cleared, overwritten, concepts to text | `test_limits_fill_clear_or_stay` (4) |
| base Q, stored T, save Q clashes | `test_a_text_typed_since_clashes_even_when_the_query_is_the_base` (4) |
| a frozen row no longer rendered the same still runs | `test_a_frozen_query_no_longer_printed_the_same_still_runs` (5) |
| version 1 documents stay readable by the old schema | `test_a_version_1_document_is_dumped_as_before` (2), `test_a_frozen_version_1_document_has_no_review_key` (4) |
| Word prints one query after `append` | `test_the_file_prints_one_query_after_append`, `test_a_working_query_beside_the_protocols_is_printed_once`, `test_the_search_strategy` (6) |
| reviewer and stranger 403 on the save, stranger 404 on the reads | `test_who_saves_to_the_protocol` (4), `test_who_reads_the_protocols_query`, `test_another_projects_row_is_never_matched` (3), `test_who_counts_a_concept` (8) |
| one version per save | `test_a_save_is_one_version_and_one_row`, `test_the_same_request_again_adds_nothing` (4) |
| two saves at once | `test_two_saves_at_once_make_one_version` (4) |
| concurrent autosave | `test_an_autosave_of_the_strategy_waits`, `test_a_save_after_an_open_autosave_is_refused`, `test_a_protocol_autosave_meanwhile_clashes` (4) |
| restore finds its row | `test_a_restore_finds_its_frozen_row`, `test_a_restore_finds_the_longer_of_two_nested_queries` (4) |
| run of a frozen version after the strategy moved on | `test_a_frozen_version_runs_after_the_strategy_moved_on`, `test_a_register_runs_a_frozen_version` (5) |
| unknown version refused before any call | `test_a_version_never_saved_is_refused_before_pubmed` (5), existing `test_no_strategy_or_another_version_is_409_before_any_call` (5) |
| append-only for every role; project delete | `test_a_row_is_never_changed_or_deleted`, `test_deleting_the_project_deletes_its_rows` (1) |
| privacy; roundtrip | `test_a_save_to_the_protocol_leaks_no_text`, `test_a_refused_key_is_not_repeated` (4), `test_concept_counts_leak_no_text` (8); `test_0116_search_strategy_versions_roundtrip` (1) |
| beyond section 5: R7 register, R8 list, R9, R10, R11 | `test_a_register_run_of_the_protocols_document_is_the_protocols` (5); `test_a_run_is_compared_with_the_protocols_query`, `test_the_list_makes_a_fixed_number_of_statements` (6); `test_a_search_only_protocol_is_still_asked`, `test_a_save_of_the_search_part_keeps_the_questions` (7); `test_count_and_without` (8); `test_peer_review_makes_version_2` (2) |

---

### Task 1: The table of frozen strategies

**Files:** Create `backend/alembic/versions/0116_search_strategy_versions.py`, `backend/app/models/search_strategy_version.py`, `backend/tests/integration/test_search_strategy_versions_table.py`. Modify `backend/app/models/__init__.py`, the privilege manifest (generated), `backend/tests/integration/test_migration_roundtrip.py`.

**Produces:** `SearchStrategyVersion(Base, UUIDMixin)`: `project_id`, `strategy_version: int`, `document: dict[str, Any]`, `query_text: str`, `created_by: UUID`, `created_at: datetime`.

**Rules:** Copy the shape of `0113_protocol_marks.py` and `models/protocol_mark.py`. `revision = "0116_search_strategy_versions"`, `down_revision = "0115_search_suggestions"`; `SET LOCAL lock_timeout = '10s'` first. Columns: `project_id` FK CASCADE; `strategy_version` BigInteger; `document` JSONB; `query_text` Text; `created_by` FK `profiles` RESTRICT; `created_at` timestamptz default `clock_timestamp()`; all NOT NULL. Checks, with short names: `strategy_version` (`strategy_version >= 1`), `document` (`jsonb_typeof(document) = 'object'`), `query_text` (`query_text ~ '\S'`). Indexes `(project_id, created_at)` and `(created_by)`. Trigger `BEFORE UPDATE OR DELETE FOR EACH ROW` on its own function `public.refuse_search_strategy_version_change()` (`SET search_path = ''`, EXECUTE revoked from PUBLIC, anon, authenticated), with the project-delete exception written as in 0113. RLS on, one policy `deny_all`, `REVOKE ALL` from anon and authenticated. Downgrade drops table, then function.

- [ ] **Step 1: Gate.** `git fetch origin dev && git merge origin/dev`, then `git ls-tree --name-only origin/dev backend/alembic/versions/ | grep -E '/[0-9]{4}_' | tail -3`. Expected: the last is `0115_search_suggestions.py`. If 0116 is taken, use the next number everywhere in this plan and chain on that head. The private database exists already.
- [ ] **Step 2: Failing tests.** In `test_search_strategy_versions_table.py`, raw SQL as `test_protocol_marks_table.py`:
  - `test_a_row_is_never_changed_or_deleted[update|delete]`: `DBAPIError` for the owner role, and the row is still there after the savepoint. `test_deleting_the_project_deletes_its_rows`: `project_delete_service.delete_project_row`, then 0 rows.
  - `test_a_bad_row_is_refused[version_0|array_document|blank_query]`: `IntegrityError`. `test_clients_cannot_reach_it[anon|authenticated]`: SELECT and INSERT refused, by the helper `attempt`.

  In `test_migration_roundtrip.py`: `expected_head = "0116_search_strategy_versions"`, and `test_0116_search_strategy_versions_roundtrip` on the pattern of 0113 (table, function, trigger, policy there after upgrade; gone after `0116_search_strategy_versions-1`; there again after upgrade).
- [ ] **Step 3:** `pg uv run pytest -q tests/integration/test_search_strategy_versions_table.py` in `backend`. Expected: FAIL, `relation "public.search_strategy_versions" does not exist`.
- [ ] **Step 4: Implement** migration and model; register the model in the imports and `__all__`. Then `pg uv run alembic upgrade head && pg uv run alembic check` (expected `No new upgrade operations detected.`) and `pg uv run python -m app.infrastructure.privileges regenerate`; the diff names only the new table.
- [ ] **Step 5:** `pg uv run pytest -q tests/integration/test_search_strategy_versions_table.py tests/integration/test_migration_roundtrip.py tests/integration/test_privilege_manifest.py`. Expected: all pass.
- [ ] **Step 6:** Backend gates. Commit `feat(search): table of the strategies saved to the protocol`.

### Task 2: Peer review in the document, and the limits as protocol text

**Files:** Create `backend/app/services/search/render/protocol_fields.py`, `backend/tests/unit/test_protocol_limit_fields.py`. Modify `backend/app/schemas/search_strategy.py`, `backend/app/services/search/strategy.py` (`_read`), API types. Test: `backend/tests/unit/test_strategy_document.py`, `backend/tests/integration/test_search_strategy_service.py`, `frontend/test/strategyDocument.test.ts`.

**Produces:** `PeerReview(KnownKeysOnly)`; `ProtocolLimitFields(BaseModel)`; `limit_fields(document: StrategyDocument) -> ProtocolLimitFields`; `StrategyRead.protocol_fields`.

**Rules:** Both documents get the same two fields and one shared after-validator:

```python
class PeerReview(KnownKeysOnly):
    """Who reviewed the query, when, and the query they read."""
    name: ReviewerName          # 1..200, one line, trimmed, no NUL: the helpers of Label
    reviewed_on: date           # not after today UTC + 1 day, as ``searched_on``
    note: ReviewNote | None = None   # at most 1000
    query_text: QueryText

version: Literal[1, 2]
# Left out when there is none: a version 1 document is dumped as an older prumo reads it.
peer_review: PeerReview | None = Field(default=None, exclude_if=lambda review: review is None)

def _version_of_its_shape(self) -> Self:
    if (self.version == 2) != (self.peer_review is not None):
        raise ValueError("A document with a peer review is version 2, and one without is version 1")
    return self
```

Error texts repeat no input. `limit_fields`: a text strategy or no limit gives nulls; dates are `date.isoformat()`; languages are `", ".join(one.capitalize() for one in languages)` (`"English, Portuguese"`).

- [ ] **Step 1: Failing tests.** `test_a_version_1_document_is_dumped_as_before[blocks|text]`: `document(raw).model_dump(mode="json")` and the parsed `model_dump_json()` have exactly the keys of today, written out in the test (`version, mode, concepts, limits, known_articles, reused, …` as the current dump prints them), and no `peer_review`. `test_peer_review_makes_version_2`: accepted with version 2 and dumped with the key; version 1 with a review and version 2 without are refused; a two-line name, 201 characters, a note of 1001, a date three days ahead are refused, and no message repeats the text (extend `test_no_message_repeats_the_text`). `test_limit_fields`: parametrized on no limits, one-sided dates, two languages, text strategy. In the service file, `test_the_read_carries_the_protocol_fields` and `test_a_document_with_a_review_is_stored_and_returned`; `test_a_document_of_a_newer_version_is_told` moves to version 3. In the browser test, `a version 2 document keeps its review`: `documentToSave` of a version 2 document with a changed concept still has `version: 2` and the same `peer_review`, and `sameDocument(document, structuredClone(document))` is true.
- [ ] **Step 2:** `pg uv run pytest -q tests/unit/test_strategy_document.py tests/unit/test_protocol_limit_fields.py`. Expected: FAIL (`ModuleNotFoundError` for the renderer, `extra_forbidden` for `peer_review`); `test_a_version_1_document_is_dumped_as_before` passes already and is the guard.
- [ ] **Step 3: Implement**; update the module docstring (versions 1 and 2). `rg "version.*Literal\[1\]|version: 1" backend/app frontend --glob '!frontend/types/**'` to see every reader; `newBlocksStrategy` stays at 1.
- [ ] **Step 4:** `npm run generate:api-types`; check that `peer_review` is optional in `BlocksStrategy` and `TextStrategy`. `pg uv run pytest -q tests/unit/test_strategy_document.py tests/unit/test_protocol_limit_fields.py tests/integration/test_search_strategy_service.py tests/integration/test_search_strategy_api.py` and `npm run test:run -- frontend/test/strategyDocument.test.ts`. Expected: all pass.
- [ ] **Step 5:** Both gates. Commit `feat(search): a strategy can carry its peer review`.

### Task 3: One resolver for the protocol's query, and its read

**Files:** Create `backend/app/services/search/protocol_query.py`, `backend/app/schemas/protocol_query.py`, `backend/tests/unit/test_protocol_query.py`, `backend/tests/integration/test_protocol_query.py`, `backend/tests/integration/helpers/protocol_search.py`. Modify `backend/app/api/v1/endpoints/search_strategies.py`, API types. Test: `backend/tests/unit/test_search_strategies_endpoint_unit.py`, `test_search_route_limits.py`.

**Consumes:** Tasks 1 and 2; `live_state`, `current_strategy`, `profile_names`. **Produces:**

```python
Placement = Literal["replace", "append"]
def block_of(text: str, query: str) -> tuple[int, int] | None
def pick_query(text: str, queries: Sequence[str]) -> int | None       # newest first; the index of the one P holds
def stands_alone(text: str, query: str, others: Sequence[str]) -> bool   # as whole lines, not only inside the block of another
def protocol_text_after(text: str, held: str | None, query: str, placement: Placement | None,
                        longer: Sequence[str] = ()) -> str | None          # None: typed, ask

@dataclass(frozen=True)
class QuerySource:
    query_text: str
    strategy_version: int
    stored: StrategyDocument | dict[str, Any] = field(repr=False)  # raw for a frozen row
    saved_at: datetime | None      # None: the working query
    saved_by: UUID | None

@dataclass(frozen=True)
class ProtocolQuery:
    origin: Literal["saved", "typed", "none"]
    source: QuerySource | None
    holds_working: bool = False    # the working query stands in P, also when a newer frozen one is the answer

async def find_query(db, project_id: UUID, text: str, working: CurrentStrategy | None) -> ProtocolQuery
async def longer_queries(db, project_id: UUID, query: str) -> list[str]
def document_of_source(source: QuerySource) -> StrategyDocument        # StrategyUnreadableError
def version_holding(state: LiveState) -> int | None
async def read_protocol_query(db, project_id: UUID) -> ProtocolQueryRead
```

**Rules:**

```python
def _places(text, query):
    """Every place where ``query`` stands in ``text`` as whole lines."""
    if not query.strip():
        return []
    found, at = [], text.find(query)
    while at != -1:
        end = at + len(query)
        if (at == 0 or text[at - 1] == "\n") and (end == len(text) or text.startswith(("\n", "\r\n"), end)):
            found.append((at, end))
        at = text.find(query, at + 1)
    return found

def block_of(text, query):
    """Where ``query`` stands in ``text`` as whole lines, when it does so exactly once."""
    places = _places(text, query)
    return places[0] if len(places) == 1 else None

def _inside(place, blocks):
    return any(o != place and o[0] <= place[0] and place[1] <= o[1] for o in blocks)

def pick_query(text, queries):
    """The first of ``queries`` whose block is not strictly inside the block of another."""
    blocks = [block_of(text, query) for query in queries]
    known = {block for block in blocks if block}
    for index, block in enumerate(blocks):
        if block and not _inside(block, known):
            return index
    return None

def stands_alone(text, query, others):
    known = {block for other in others if (block := block_of(text, other))}
    return any(not _inside(place, known) for place in _places(text, query))

def protocol_text_after(text, held, query, placement, longer=()):
    """``longer``: the frozen queries that contain ``query``; only they can win over it once it is saved."""
    def answers(after):
        return pick_query(after, [query, *longer]) == 0

    if not text.strip():
        return query
    if held is not None and (block := block_of(text, held)):
        after = text[: block[0]] + query + text[block[1] :]
        if answers(after):
            return after
    if placement == "replace":
        return query
    after = f"{text}\n\nPubMed strategy:\n{query}"
    return after if placement == "append" and answers(after) else None
```

- `find_query`: blank text → `none`. All frozen candidates in one statement, `WHERE SearchStrategyVersion.project_id == project_id AND func.strpos(text, SearchStrategyVersion.query_text) > 0`, ordered by `created_at DESC, id DESC`, without `document`. `pick_query(text, [*their query texts, working.query_text])` (the working query last, when there is one) names the winner; none → `typed`. When the winner is a frozen row, its document is read by a second statement, `WHERE id == row_id AND project_id == project_id`. **Both statements filter on `project_id`.** Two statements at most, whatever the number of rows. `holds_working` is `stands_alone(text, working.query_text, the frozen texts)`; false without a working query or with a blank text.
- `longer_queries`: the `query_text` of the project's frozen rows that contain `query` and are not equal to it, one statement: `WHERE project_id == project_id AND func.strpos(SearchStrategyVersion.query_text, query) > 0 AND query_text != query`. It filters on `project_id` like the two above.
- `document_of_source` validates raw JSON through one public `strategy.parse_document(raw)`, made from today's `_document(row)`, whose body moves there.
- P is `field_values(state.snapshot)["search_strategy"]`; `check_protocol_boundary.py` allows `LiveState.snapshot`, and its list does not grow.
- `version_holding`: null without history or when `search_strategy` is in `state.stale`; else the newest version whose `changed_fields` has it; else, with P not blank, the first version's number; else null.
- The module docstring says that it checks no membership, and that nothing else derives where a query stands.
- Helper file: `set_text(db, pid, text)` (a `save_protocol` of `search_strategy`), `freeze(db, pid, raw, version, query=None) -> UUID` (one raw insert).

- [ ] **Step 1: Failing unit tests.** `test_block_of`: whole text; first, middle and last lines; `\r\n`; inside a longer line → None; twice → None; twice of which once inside a line → found; blank query → None. `test_pick_query`: two unrelated queries → the first given; `"asthma"` before `"asthma\nAND child"` in P = the longer → the longer; the longer absent from P → the short one; the same text twice → the first; three levels → the outermost; no block → None. `test_protocol_text_after`: blank P; block replaced; typed × replace, append (exact string, one blank line), null → None; Q already elsewhere in P → None without placement, and also with `append`; P = `"Current:\nQ2\n\nPrevious:\nQ1"`, held `Q2`, Q `Q3` → only `Q2` is replaced; P = `"old\nAND child"`, held `old`, Q `asthma`, `longer` = `["asthma\nAND child"]` → None with null, P plus the added part with `append`, `asthma` with `replace`. `test_stands_alone`: Q beside another query → true; Q twice → true; Q only inside the block of a longer one → false; Q with other spacing → false. `test_only_the_query_block_changes`: P = `"Note.\n\nold\n\nEmbase:\n'x'/exp"`, held `old`, Q `new` → the same string with `new`.
- [ ] **Step 2: Failing integration tests** through the route:
  - `test_who_reads_the_protocols_query[viewer 200|reviewer 200|manager 200|stranger 404]`; `test_no_text_is_none`; `test_prose_is_typed` (`protocol_text` returned, `query_text` null).
  - `test_the_newest_frozen_row_wins`: two rows with one text; `saved_at` and `strategy_version` are the newer's; `written` equals `limit_fields` of its document. `test_the_working_query_is_found_without_a_row`: `saved`, `saved_at` null. `test_a_working_query_around_a_frozen_one_wins`: frozen `"asthma"`, P and the working query `"asthma\nAND child"` → the working one.
  - `test_another_projects_row_is_never_matched`: another project has a newer frozen row with the same query, another document, another `strategy_version` and another saver. (a) This project froze the query too → its own row, version and saver. (b) It did not, and its working query is another → `typed`. In both, nothing of the other project's document, version or saver name is in the body.
  - `test_the_protocol_version_is_the_one_that_wrote_the_text`: later version of another field keeps the number; outside change of the text → null; text only in the baseline → 1; no version → null.
  - `test_a_question_changed_later_is_told[review_question|picots|title]`: true, true, false.
  - `test_reading_makes_a_fixed_number_of_statements`: 1 and 30 frozen rows, equal count. `test_a_frozen_document_of_a_newer_prumo_is_a_503`, with no query text in the body.

  Unit: `test_read_protocol_query_handler` through `__wrapped__`: a non-member gets 404 and the service is not called; a member's answer is in the envelope.
- [ ] **Step 3:** `pg uv run pytest -q tests/unit/test_protocol_query.py tests/integration/test_protocol_query.py`. Expected: FAIL, `ModuleNotFoundError: app.services.search.protocol_query`.
- [ ] **Step 4: Implement**, `npm run generate:api-types`, and run the two files with the endpoint unit file and `test_search_strategy_service.py`. Expected: all pass.
- [ ] **Step 5:** Both gates (vulture may name `protocol_text_after` and `longer_queries`, used in Task 4, and `holds_working`, used in Task 6). Commit `feat(search): one answer to which query the protocol holds`.

### Task 4: Save to protocol

**Files:** Create `backend/app/services/search/protocol_save.py`, `backend/tests/integration/test_protocol_search_save.py`. Modify `backend/app/services/protocol_page_service.py`, `backend/app/services/protocol_fields.py`, `backend/app/services/search/strategy.py`, `backend/app/schemas/protocol.py`, `backend/app/core/redaction.py`, `backend/app/api/v1/endpoints/project_protocol.py`, API types. Test: `backend/tests/unit/test_project_protocol_endpoint_unit.py`, `backend/tests/integration/test_strategy_privacy.py`, `test_protocol_page_save.py`.

**Consumes:** `find_query`, `longer_queries`, `protocol_text_after`, `document_of_source`, `limit_fields`, `versioned_write`, `write_project_columns`, `merged_columns`. **Produces:** `save_to_protocol(db, project_id, *, user_id, body: ProtocolSearchSave) -> ProtocolRead`; `SEARCH_KEYS: frozenset[str]` in `protocol_fields` (section `searches`); `ProtocolRefusalCode.STRATEGY_TEXT_TYPED`.

**Rules:**
- The clash rule moves out of `save_protocol` into two public functions of `protocol_page_service`, which both writers use: `kept_values(keep, allowed)` (the 422 for a key outside `allowed`; its message names a key only when it is in `PROTOCOL_FIELDS`, and gives the number of the others, never their text) and

```python
async def checked_edits(db, project_id, state, *, base_version, sent, kept, computed=MappingProxyType({})) -> dict[str, ProtocolFieldValue]:
    """What to write, or ``FIELD_CLASH``. A ``computed`` value was not read from the page, so
    one that equals the base is still an edit when somebody changed the stored value."""
```

  `_merge` takes `computed` and skips the test "the caller did not change it" for those keys. `save_protocol` passes none and behaves as before.
- `strategy_at` gains `for_update: bool = False`, handed to `_row`.
- `write()` in `save_to_protocol`, inside one `versioned_write(..., actor=VersionActor(user_id=user_id), note=body.note)`:

```python
state = await live_state(db, project_id)
document = await strategy_at(db, project_id, body.strategy_version, for_update=True)
query = render_query(document)
if not query.strip():
    raise ValidationError("This strategy has nothing to search yet.", field="strategy_version")
if document.mode == "blocks" and LIMIT_KEYS & sent.keys():
    raise ValidationError("Dates and languages come from the strategy's limits.", field="fields")
stored = field_values(state.snapshot)
text = stored["search_strategy"]
working = CurrentStrategy(query_text=query, version=body.strategy_version, mode=document.mode, document=document)
held = (await find_query(db, project_id, text, working)).source
longer = await longer_queries(db, project_id, query)
after = protocol_text_after(text, held and held.query_text, query, body.placement, longer)
if after is None:
    raise ProtocolConflictError(code=ProtocolRefusalCode.STRATEGY_TEXT_TYPED, base_version=state.base_version,
                                clashes=[ProtocolClash(key="search_strategy", current=text)])
before = limit_fields(document_of_source(held)) if held else ProtocolLimitFields()
computed = {"search_strategy": after} | _limits(limit_fields(document), before, stored, sent)
edits = await checked_edits(db, project_id, state, base_version=body.base_version, sent=sent, kept=kept, computed=computed)
if edits or await _newest_version(db, project_id) != body.strategy_version:
    db.add(SearchStrategyVersion(project_id=project_id, strategy_version=body.strategy_version,
                                 document=document.model_dump(mode="json"), query_text=query, created_by=user_id))
if edits:
    await write_project_columns(db, state.project, columns=merged_columns(state.snapshot, edits))
```

- `after` is never checked with `find_query`: the row of this save does not exist yet, so an older frozen query elsewhere in P would win there and refuse a good save.
- `ProtocolSearchSave` cleans its own refusals. It redefines `_no_nul` (same name, so the inherited one, whose text names the place, does not run) with a text without the place, and adds one wrap validator. `_schema_names` of `core/redaction.py` becomes the public `schema_names`:

```python
@model_validator(mode="wrap")
@classmethod
def _repeats_no_key(cls, data: Any, handler: ModelWrapValidatorHandler[Self]) -> Self:
    """The errors as they are, with ``*`` in their place for a key the caller made up."""
    try:
        return handler(data)
    except PydanticValidationError as refused:
        declared = schema_names(cls.model_json_schema())
        raise PydanticValidationError.from_exception_data(cls.__name__, [
            InitErrorDetails(type=e["type"], input=None, ctx=e.get("ctx", {}),
                             loc=tuple(p if isinstance(p, int) or p in declared else "*" for p in e["loc"]))
            for e in refused.errors()
        ]) from None
```

- `_merge` tests `value == current[key]` before it looks for a clash, for `computed` keys too: that is what makes a repeated request harmless. Keep that order.
- `_limits` gives, for each of the three keys not in `sent`: the new value when the limit exists; `""` when it does not and the stored value equals the one in `before`; nothing otherwise. `LIMIT_KEYS` is `protocol_metadata.` plus the field names of `ProtocolLimitFields`, written once.
- Before the locks: `sent = submitted_values(body.fields)`; a key outside `SEARCH_KEYS - {"search_strategy"}` → 422 `field="fields"`; `submitted_values` returns registry keys only, so naming them is safe. `kept_values(body.keep, SEARCH_KEYS)`.
- The handler calls the service and commits, as `save_project_protocol`. It logs nothing with text. No mark is written: a final protocol gets its amendment from the existing route.

- [ ] **Step 1: Failing tests** in `test_protocol_search_save.py`:
  - `test_who_saves_to_the_protocol[manager 200|reviewer 403|viewer 403|stranger 403]`.
  - `test_where_the_query_goes`: parametrized (stored text, frozen, placement) → text or `STRATEGY_TEXT_TYPED`, for blank, frozen block, working block, typed × 3; the refusal's details hold the text, and no version and no row exist.
  - `test_a_save_keeps_the_notes_and_the_other_strategy`: append, change the strategy, save again without placement: only the block differs.
  - `test_limits_fill_clear_or_stay`: (a) dates and languages written as ISO and `English, Portuguese`; (b) limit removed, field untouched → `""`; (c) limit removed, field typed over → stays; (d) limit there, field typed over since the last save with a fresh `base_version` → overwritten; (e) concepts to text: three rendered values cleared, a typed one stays; (f) text strategy and a sent date → the sent one.
  - `test_a_text_typed_since_clashes_even_when_the_query_is_the_base`: base Q, a colleague stores T, save Q with `placement="replace"` and the old base → 409 `FIELD_CLASH` with T; the same with `keep` naming T → Q; `keep` naming an older text → 409.
  - `test_a_sent_field_follows_the_rule_of_the_page`: `databases` changed by both → clash; equal to the base → a colleague's stays.
  - `test_what_the_body_may_not_hold`: a title, `search_strategy`, a date with a concept strategy, `keep` of a title, an unknown key, placement `"first"` → 422 and nothing written.
  - `test_an_old_strategy_version_is_refused` (409, no details), `test_an_empty_strategy_is_refused` (422).
  - `test_a_save_is_one_version_and_one_row`: text, limits and databases together → one version whose `changed_fields` are those keys, `origin` `edit`, `protocol_revision` unchanged, one row.
  - `test_a_save_that_changes_nothing`: again with a fresh `base_version` and the same strategy version → no version, no row; after a strategy save that keeps the query → one row, no version.
  - `test_the_same_request_again_adds_nothing[blank|replace|append]`: the exact same body twice, the OLD `base_version` and `databases` in `fields` included → 200 both times, one `edit` version, one row, the query once in the text.
  - `test_a_refused_key_is_not_repeated`: `keep` with an unknown key that is a marker, and `keep` with a title → 422; the marker is not in the message, the title's key may be. An unknown marker key in `fields`, in `fields.protocol_metadata`, in the `current` of a `keep` and in the body itself, and one with a NUL character → 422; the marker is nowhere in the answer (`response.text`), and a wrong value under a known key still names that key. The marker is in no log line and no span (`assert_sent_nowhere`) in any case. The same `keep` on `PATCH /protocol`: extend `test_a_bad_keep_is_422` (`test_protocol_page_save.py`), case `unknown`, with "the key is not in the message".
  - `test_a_frozen_version_1_document_has_no_review_key`; `test_a_save_never_records_an_amendment` (final protocol: `protocol_marks` has the same rows).
  - `test_a_restore_finds_its_frozen_row`: save Q1, change, save Q2, `restore_version` of the first → the GET answers `saved`, Q1 and its `strategy_version`.
  - `test_a_restore_finds_the_longer_of_two_nested_queries`: text strategies; save A = `"asthma\nAND child"`, then B = `"asthma"`, then restore the version that holds A → the GET names A, its `strategy_version` and document; the next save of a third query replaces all of A, and `AND child` is gone.
  - `test_a_working_query_that_holds_the_saved_one`: B saved, somebody types the line `AND child` after it, the strategy becomes A, save without placement → the text is A once, one new row.
  - `test_an_older_query_elsewhere_is_no_obstacle`: Q1 and then Q2 frozen, P = `"Current:\nQ2\n\nPrevious:\nQ1"`; saving Q3 without placement → 200, P with `Q3` in the place of `Q2` and the rest as it was, and the GET names Q3 and its `strategy_version`.
  - `test_a_save_never_completes_an_older_query[null|append|replace|other_project]`: A was frozen once; P is `"old\nAND child"` with `old` frozen; saving B without placement → `STRATEGY_TEXT_TYPED`; with `append` → 200, P, a blank line, `PubMed strategy:` and B; with `replace` → P is B alone; after both the GET names B. With A frozen only in another project, null → 200 and only `old` is replaced.
  - `test_two_saves_at_once_make_one_version`: `race` of two equal saves → one version, one row.
  - `test_an_autosave_of_the_strategy_waits`: `race` with `save_to_protocol` first and `save_strategy` second → the frozen document is the old one.
  - `test_a_save_after_an_open_autosave_is_refused`: `race` with, as first, a raw `UPDATE public.search_strategies SET row_version = row_version + 1, document = … WHERE project_id = …` left uncommitted (`save_strategy` commits by itself, so it holds no lock and cannot be first), and `save_to_protocol` second. It waits, then raises `StrategyChangedError`; the second coroutine catches it and keeps its code, as `test_two_choices_at_once_make_one_draft` does. No version, no row.
  - `test_a_protocol_autosave_meanwhile_clashes`: `race` with `save_protocol` of a note in `search_strategy` first → `FIELD_CLASH`, the note stays.

  In `test_strategy_privacy.py`, `test_a_save_to_the_protocol_leaks_no_text`: a marker in the query and in the typed text; 200, both 409 and the 422 pass `assert_sent_nowhere`. Unit: `test_save_protocol_search_handler` through `__wrapped__`: service called with the body, commit awaited once; not on a refusal.
- [ ] **Step 2:** `pg uv run pytest -q tests/integration/test_protocol_search_save.py`. Expected: FAIL, 405 or 404 on the route.
- [ ] **Step 3: Implement**, `npm run generate:api-types`.
- [ ] **Step 4:** `pg uv run pytest -q tests/integration/test_protocol_search_save.py tests/integration/test_protocol_page_save.py tests/integration/test_strategy_privacy.py tests/unit/test_project_protocol_endpoint_unit.py`. Expected: all pass; in `test_protocol_page_save.py` only the assertion on the message was added.
- [ ] **Step 5:** Both gates. Commit `feat(protocol): save the search strategy to the protocol`.

### Task 5: Runs accept the protocol's version

**Files:** Modify `backend/app/services/search/protocol_query.py`, `pubmed_run.py`, `register_run.py`. Test: `backend/tests/integration/test_strategy_run.py`, `test_register_search_run.py`.

**Produces:** `Runnable(document: StrategyDocument, query_text: str)`; `runnable(db, project_id, version: int, *, query: str | None = None) -> Runnable`; `run_snapshot(db, project_id, version, ran: Runnable, *, by_document: bool = False) -> dict[str, Any]` = `{"row_version", "document", "protocol_version"}`.

**Rules:**
- `runnable`: the stored strategy when its version is `version` and, with `query`, its rendered text equals it. Else the newest frozen row of the project with that `strategy_version` and, with `query`, that `query_text`; its text is the row's and is not rendered. Else `StrategyChangedError`. The stored version is compared before its document is parsed.
- `run_snapshot`: `protocol_version = version_holding(state)` when `find_query(...)` is `saved` and the run is the protocol's, else null. PubMed: the source's `query_text` equals `ran.query_text`. A register (`by_document=True`): `document_of_source(source)` equals `ran.document`, or `render_query(ran.document)` or `ran.query_text` equals the source's `query_text`; a source document that cannot be read counts as not equal. A working strategy that cannot be read counts as none.
- PubMed passes the query; the register passes none and prints its expression from the document. `check_register` accepts the frozen version too, so the check and the run agree. Both snapshots are complete before `spend_a_run`, which ends the transaction before the network.
- `pubmed_run._snapshot` and the inline dict of `run_register_search` go. `strategy_at` stays strict for known articles, suggestions and counts.

- [ ] **Step 1: Failing tests.** `_kept(version)` in `test_strategy_run.py` gains `"protocol_version": None`, and so does the exact snapshot in `test_a_run_stores_the_search_and_queues_its_ids` (`test_register_search_run.py`). Then:
  - `test_a_frozen_version_runs_after_the_strategy_moved_on`: save to the protocol, change the strategy, run the frozen text with its version → 200, the snapshot has the frozen document and the protocol version.
  - `test_a_frozen_query_no_longer_printed_the_same_still_runs`: a row whose `query_text` is not what its document renders, once with the strategy moved on and once with it still at that version → 200 with the row's text.
  - `test_a_version_never_saved_is_refused_before_pubmed`: 409, then `nothing_happened()`; also a version frozen in another project.
  - `test_the_protocols_text_with_another_versions_number_is_refused`.
  - `test_a_run_of_the_working_strategy_names_no_protocol_version`: the protocol holds another query → null.
  - `test_a_register_runs_a_frozen_version`: check and run after the strategy moved on → the frozen concepts' expression, `protocol_version` set.
  - `test_a_register_run_of_the_protocols_document_is_the_protocols`: the strategy is still at the saved version, and the frozen row (also P) has a `query_text` that today's printing of its document does not give → `protocol_version` set. With another working document and another query → null.
- [ ] **Step 2:** `pg uv run pytest -q tests/integration/test_strategy_run.py tests/integration/test_register_search_run.py`. Expected: FAIL, 409 `STRATEGY_CHANGED` on the frozen runs and a missing `protocol_version` key.
- [ ] **Step 3: Implement.** Run the two files again, with `test_known_articles.py` and `test_term_counts.py` unedited. Expected: all pass, including `test_the_strategy_is_read_in_a_transaction_closed_before_pubmed`.
- [ ] **Step 4:** Backend gates. Commit `feat(search): run the query the protocol holds`.

### Task 6: The search list and Word compare texts

**Files:** Modify `backend/app/services/search/listing.py`, `backend/app/schemas/search_run.py`, `backend/app/services/protocol_word_service.py`, `protocol_word_content.py`, API types, `frontend/components/search/{SearchList,SearchListRow,SearchSection}.tsx`, `frontend/lib/copy/search.ts`. Test: `backend/tests/integration/test_search_listing.py`, `test_search_listing_register.py`, `test_protocol_word_api.py`, `backend/tests/unit/test_protocol_word_content.py`, `frontend/test/components/SearchSection.test.tsx`.

**Rules:**
- List: read `live_state` and the working strategy (unreadable → none), then `find_query`. Origin `saved` → compare every run with its source, `compared_with="protocol"`; else with the working strategy, `"working"`. A register row is compared through `_expression(document, search)`; an unreadable document gives that row null. Origin not `saved` and an unreadable working strategy → every state null, `compared_with` null. The query reads run once per list, not per row.
- Browser: `SearchList` takes `comparedWith` and hands it to each row. Copy key `earlierStrategy` goes; `differsFromProtocol: "Query differs from the protocol's"` when `compared_with` is `'protocol'`, `differsFromWorking: 'Query differs from the strategy in Search'` otherwise. The word "earlier" is shown nowhere.
- Word: `WordInputs.strategy` stays the working query, `"unreadable"` or none, and `WordInputs.working_in_protocol: bool` is the resolver's `holds_working`: true when the resolver's query equals the working one, and also when the working one stands in the text beside a newer frozen query. `_strategy` prints the field; then nothing when `working_in_protocol`, and nothing when the whole field equals the query apart from spacing (`written.split() == strategy.query_text.split()`, the comparison of today, which stays); else `Working strategy, not in the protocol (PubMed, version N):` and the query. With an empty field that line carries the label, as today. The unreadable sentence stays. So a query that stands in the printed text as rendered is never printed a second time. Two texts look alike and are still printed: a query only inside a longer one, which is another query, and one typed with other spacing within a note, which for the resolver (R3) is not the query.

- [ ] **Step 1: Failing tests.**
  - `test_a_run_is_compared_with_the_protocols_query`: Q1 saved to the protocol and run, strategy moves to Q2 and runs → Q1 `current`, Q2 `earlier`, `compared_with` `protocol`; then the protocol's text becomes prose → the other way round, `working`.
  - `test_a_register_row_is_compared_with_the_protocols_document`; `test_an_unreadable_strategy_does_not_hide_the_protocols` (frozen query found, working unreadable → states told).
  - `test_the_list_makes_a_fixed_number_of_statements` also runs with 1 and 30 frozen rows.
  - `test_the_file_prints_one_query_after_append`: typed note, save with `append` → the query is once in the paragraphs, and no line starts with "Working strategy".
  - `test_a_working_query_beside_the_protocols_is_printed_once`: Q1 and then Q2 frozen, P = `"Q2\n\nQ1"`, the working query is Q1 again → Q1 is once in the paragraphs, and no line starts with "Working strategy". With P = `"asthma\nAND child"` frozen and the working query `asthma` → the new line and `asthma` are printed.
  - `test_the_search_strategy` (unit): constants become the new line; `equal-but-for-spacing` keeps its expected blocks (the field alone, `working_in_protocol` false). New cases: `in-the-protocol` (a note around the query, true → the field alone); `other-in-the-protocol` (another query in the field, false → the field, the new line, the working query); `spacing-and-a-note` (typed note plus the query with other spacing, false → printed, since the whole field is not the query). `test_the_saved_query_is_printed_and_never_logged` takes the new line.
  - Browser: `a run whose query differs says from what`: `compared_with` `protocol`, `working` and missing → the two sentences above, and the row `current` says neither. The constant `EARLIER` of the next test takes the working sentence.
- [ ] **Step 2:** `pg uv run pytest -q tests/integration/test_search_listing.py tests/integration/test_search_listing_register.py tests/integration/test_protocol_word_api.py tests/unit/test_protocol_word_content.py`; `npm run test:run -- frontend/test/components/SearchSection.test.tsx`. Expected: FAIL on the new names and strings.
- [ ] **Step 3: Implement**, `npm run generate:api-types`, run both again. Expected: all pass. `rg -n "earlierStrategy|earlier strategy|saved in Search \(" frontend backend/app` prints nothing outside `frontend/types`.
- [ ] **Step 4:** Both gates. Commit `feat(search): say what a run's query differs from`.

### Task 7: A protocol with only a search is not started

**Files:** Modify `backend/app/services/protocol_history.py`, `protocol_draft_runner.py`, `protocol_draft_service.py`, `protocol_page_service.py`, `backend/app/repositories/protocol_version_repository.py`, `backend/app/services/protocol_version_service.py` (`saved_after`), `backend/app/schemas/protocol.py`, `backend/app/schemas/protocol_draft.py`, API types. Test: `backend/tests/unit/test_protocol_history.py`, `backend/tests/integration/test_protocol_page_read.py`, `test_protocol_draft_runner.py`, `test_protocol_draft_start.py`, `frontend/test/hooks/useAskedQuestions.test.tsx`.

**Produces:** `protocol_is_unstarted(values, history) -> bool`; `ProtocolRead.is_unstarted: bool | None`.

**Rules:**
- `protocol_is_unstarted` and `protocol_is_empty` share one private function over a set of fields; the first leaves out the section `searches`.
- The runner's `_protocol_is_empty` becomes `_protocol_is_unstarted`, in both places. `protocol_is_empty` still decides Word, Export and Mark as final.
- `saved_after(..., outside: Collection[str])` skips versions whose `changed_fields` are all in `outside` (`~ProtocolVersion.changed_fields.contained_by(...)`); its one caller passes `SEARCH_KEYS`. An empty `changed_fields` is contained in every set, so a `baseline` is skipped too. That is right: the first save writes it together with its own version, which decides. The days of `TEXT_KEPT_FOR` then count from the first version that changed something else. Update the docstring of `saved_after` and the comment in `_left` ("any later version is a save").
- While questions stand, `ProtocolDraftAsk.version` is the **latest** version number, read before `saved_after`. Today's page ends questions when its own version is higher, then reads the state again: with the newer number they come back, with no change in the browser. Description: "The latest protocol version they still stand at; 0: none."

- [ ] **Step 1: The helper, still green.** In `test_protocol_draft_start.py`, `_add_version` writes `'{}'` as `changed_fields` always, which the new filter would skip. Give it `changed: Sequence[str] = ("review_title",)`, written for every number but 1; a baseline (number 1, forced by the check `baseline_first`) stays empty, as in production. Three tests use version 1 alone as "the save" after the questions, which production never writes, so each now adds version 1 and then version 2, both with the same `ago`: `test_the_seven_days_begin_at_the_save` (its later save becomes version 3), `test_the_answer_to_a_repeated_ask_follows_the_same_rules`, `test_a_failed_choice_after_a_save_gives_the_idea_only`. Their assertions do not change. Run the file: all pass before any product change.
- [ ] **Step 2: Failing tests.** `test_a_protocol_with_only_a_search_is_unstarted` (unit; plus one PICOTS text → started, and `is_empty` false in both). `test_the_page_says_whether_it_is_started` (integration: databases only → `is_empty` false, `is_unstarted` true, `word` true). `test_a_search_only_protocol_is_still_asked` (runner: a vague idea over a protocol with databases and a query ends `asked`), and `test_a_search_saved_meanwhile_does_not_stop_the_question` (the save lands during the question call; still `asked`). `test_a_save_of_the_search_part_keeps_the_questions` (start: asked at 1, a version changing only `protocol_metadata.databases` → the same questions with `version` 2; then a version changing the title → gone, and the idea is given back; both through `_add_version(..., changed=…)`). `test_a_first_save_of_the_search_part_keeps_the_questions`: asked at 0, then a real `versioned_write` of `databases` on a protocol without history (baseline and edit) → the questions stand with `version` 2. Browser guard: `questions come back when the state is read at the newer version`: page at 2 with ask 1 → null and one invalidation; ask 2 → shown.
- [ ] **Step 3:** `pg uv run pytest -q tests/unit/test_protocol_history.py tests/integration/test_protocol_page_read.py tests/integration/test_protocol_draft_runner.py tests/integration/test_protocol_draft_start.py`. Expected: FAIL, `ImportError: protocol_is_unstarted`; once that exists, the runner test ends `done` and the start test finds no questions.
- [ ] **Step 4: Implement**, `npm run generate:api-types`, run again with `test_protocol_draft_api.py` and `npm run test:run -- frontend/test/hooks/useAskedQuestions.test.tsx`. Expected: all pass; `test_a_save_ends_them_and_gives_the_idea_back` unedited.
- [ ] **Step 5:** Both gates. Commit `feat(protocol): a search alone does not start the protocol`.

### Task 8: Concept counts, documents and the whole slice

**Files:** Create `backend/app/services/search/concept_counts.py`, `backend/tests/integration/test_concept_counts.py`. Modify `backend/app/schemas/search_strategy.py`, `backend/app/api/v1/endpoints/search_strategies.py`, API types, `docs/reference/current-strategy.md`, `docs/reference/deployment.md`, `docs/ROADMAP.md`, `backend/AGENTS.md`. Test: `backend/tests/unit/test_search_strategies_endpoint_unit.py`, `test_search_route_limits.py`, `backend/tests/integration/test_strategy_privacy.py`.

**Produces:** `count_concept(db, *, project_id, user_id, strategy_version, concept_id, open_client, cache) -> ConceptCounts`.

**Rules:**
- As `count_terms`: role and strict `strategy_at` in a session of its own, closed before cache, quota and PubMed. The 422s are raised there, so they spend nothing.
- `count` asks `render_concept(concept)`; `without` asks `render_query(document.model_copy(update={"concepts": the others}))`, only when at least three concepts have a term.
- Cache kind `concept`, one entry per printed query, value the count as text; an unreadable entry is a miss. Each miss spends one `TERM_COUNTS` unit just before its ESearch (`limit=0`).
- A spent quota answers 429; a count already made is in the cache. After PubMed fails, or 25 s for both, nothing more is asked and what is missing is null.

- [ ] **Step 1: Failing tests:** `test_who_counts_a_concept[reviewer 200|viewer 403|stranger 404]`; `test_count_and_without` (three concepts with limits: the two posted queries are exact, `count` without limits, `without` with them); `test_two_concepts_have_no_without` (also three of which one is empty: one call); `test_refused_before_quota_and_call[unknown|no_terms|text]` (422, `PubMedStub.calls == []`, all units left); `test_another_version_is_409`; `test_each_query_is_cached_on_its_own` (the second time spends 0; a change in another concept spends 1); `test_pubmed_down_is_null` (both null; the second not asked); `test_down_after_the_first_keeps_the_first`; `test_a_spent_quota_is_429`; `test_no_transaction_is_open_while_pubmed_counts`; `test_concept_counts_leak_no_text` in the privacy file, cache keys included; the handler through `__wrapped__`.
- [ ] **Step 2:** `pg uv run pytest -q tests/integration/test_concept_counts.py`. Expected: FAIL, 404 or 405 on the route.
- [ ] **Step 3: Implement**, `npm run generate:api-types`, run it with the unit and privacy files. Expected: all pass.
- [ ] **Step 4: Documents.** `current-strategy.md`: a section "The protocol's query" (the resolver's functions, the block rule, the three origins, which versions a run accepts, document versions 1 and 2, no membership checked, no text logged). `backend/AGENTS.md`, under "The search strategy": where a query stands in the protocol comes only from `search.protocol_query`; the frozen rows and the protocol's query are written only by `search.protocol_save`; the trigger of 0116 refuses a change. In the same file, under "Reading the protocol from another module", one sentence: `search.protocol_query` and `search.protocol_save` read `search_strategy` and the three limit fields from `live_state`, not from `protocol_facts`, because they need the exact stored text, the base version and the history; `check_protocol_boundary.py` cannot see a `.snapshot`, so this sentence is the record. `ROADMAP.md`: the line "Direct database search and query builder", and the paragraph that lists "direct multi-database search/query builder", say that PubMed and ClinicalTrials.gov are searched in prumo and the other databases stay outside. `deployment.md`, Rollback: after 0116 roll forward; an older image also answers 503 for a strategy with a peer review.
- [ ] **Step 5: Whole slice.** Repeat the gate of Task 1 (`origin/dev` merged, 0116 free, types regenerated). Then:

```bash
(cd backend && pg uv run alembic upgrade head && pg uv run alembic check && pg uv run pytest -q)   # Expected: no failure
npm run test:run                                                                     # Expected: no failure
npm run generate:api-types && git diff --exit-code frontend/types/api                # Expected: exit 0
bash scripts/docs/check-frontmatter.sh                                                # Expected: "passed"
git diff --stat origin/dev -- '*baseline*'                                           # Expected: empty
```

  Both gates again. Commit `feat(search): count a concept alone and the query without it`.
- [ ] **Step 6: Clean up.** Run the database recipe's Python block with only the `DROP DATABASE` statement and without the lines of `own`, then `rm ~/.cache/prumo-planning.env`. The PR text names migration 0116, the mixed-version table above, and that no page calls the three new endpoints yet.
