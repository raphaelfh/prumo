---
status: accepted
last_reviewed: 2026-10-18
owner: '@raphaelfh'
adr_number: '0016'
---

# Typed `absent_reason` marker for missing values

> **Status:** Accepted · Date: 2026-06-30 · Deciders: @raphaelfh
> **Supersedes:** N/A · **Superseded by:** N/A
> **Amends:** constitution §IX (abstention encoding); refines the emptiness
> semantics behind [ADR-0009](0009-extraction-finalize-completeness-gate.md) /
> [ADR-0015](0015-finalize-via-approve-publish.md) (the gate is unchanged; a
> marker-carrying value now counts as *filled*).

## Context and Problem Statement

A `(instance, field)` value can mean three things the stack collapses into the
same empty/`null`: **(a)** the AI abstained, **(b)** the field is untouched or
cleared, and **(c)** the source *affirmatively* does not state the item — a
real answer in evidence synthesis. Today (c) is half-represented by carrying
the literal string `"No information"` as a select `allowed_value`
(`backend/app/seed.py`), which only works because those fields are selects. A
required **numeric / date / free-text** field the source doesn't report has no
such option and cannot hold the string, so it is stuck at `null` → blocks
finalize → indistinguishable from "untouched".

Storing a disposition *as* the value is the REDCap "Missing Data Codes"
anti-pattern (typed consumers break; codes collide with real values;
numeric/date exports corrupt). Every durable clinical-data standard we
researched instead keeps the value type-correct and carries the reason in a
**separate coded sibling**: HL7 FHIR `dataAbsentReason`, CDISC SDTM
`--STAT`/`--REASND`, OMOP `concept_id 0` + `*_source_value`. The systematic-
review field (Cochrane Handbook §5.4.3, Covidence) is unanimous that "not
reported" must be a first-class recorded answer, never a blank.

## Decision Drivers

- Uniformity across **all** field types, including numeric/date (the gap).
- No legacy: one representation, no permanent read-shim, no FE/BE drift.
- Type-correct, collision-proof, machine-typed exports.
- Preserve the finalize gate's "a human resolves every required field" rule
  (ADR-0009/0015) and constitution §IX traceability.

## Considered Options

- **A — Type-independent coded marker in a sibling key**
  (`{value:null, absent_reason:<code>}`), value stays type-correct. *(chosen)*
- **B — Overload the value** (literal `"No information"` string / sentinel for
  all types). Rejected: the REDCap anti-pattern — breaks numeric/date typing
  and export, collides with real values.
- **C — Domain option only (status quo)**, marker for nothing. Rejected: leaves
  the numeric/date gap and the two-representations conflation.
- **Integration M1 (marker only for non-select types) vs M2 (canonical for all,
  selects map onto it).** Chose **M2** — M1 permanently enshrines two shapes for
  one concept.

## Decision Outcome

Chosen: **A + M2.** A closed enum `absent_reason ∈ {no_information,
not_applicable, not_evaluated}` in the value envelope; the value stays
type-correct (`null` when absent). `is_value_filled` (the single emptiness
oracle, `value_semantics.py`) treats a non-empty `absent_reason` as **filled**;
a bare `{value:null}` stays **empty/unresolved**. The frontend routes all
emptiness/abstention checks through one shared predicate mirroring the backend,
cross-checked by a shared test vector.

Precise semantics:

- **`no_information`** is available on every field; **`not_applicable`** and
  **`not_evaluated`** are opt-in per field. `"Unclear"` stays a substantive
  value. **Amended 2026-08-29** — see "Amendment: `no_information` becomes
  opt-in too" below.
- **AI abstention is a first-class acceptable proposal**
  (`{value:null, absent_reason:"no_information"}`) the reviewer accepts in one
  click — not bare `null` (**amends §IX**, `constitution.md:154`). The gate
  stays safe: it counts only human decisions / published values, so a bare AI
  proposal never self-satisfies a required field. Only `not_found` (not
  `ambiguous`) maps to the marker. `not_applicable` / `not_evaluated` are
  **human-only** dispositions (the LLM enum cannot express them once the codes
  leave `allowed_values`).
- **Consensus:** distinct answers — different codes diverge (full-envelope
  agreement key already gives this).
- **Migration:** a one-time Alembic backfill rewrites stored disposition values
  → the marker across proposals / decisions / published state, **including
  finalized runs** — covering **both** encodings (full-word `"No information"` /
  `"Not applicable"` / `"Not evaluated"` **and** PROBAST abbreviated `NI` / `NA`,
  `seed.py:155`). Scoped by each run's **frozen template version snapshot**
  (`version.schema_`), never a live-field or blind-string match, so no
  legitimate value is touched and finalized history stays lossless. The
  transitional read-shim is then removed (no permanent legacy).

Delivered in phases, all shipped to production 2026-07-01/02: Phase 0
marker-aware readers (#458), Phase 1 write contract + AI marker (#460), Phases
2–3 template/select unification + data migration `0039_absent_reason_backfill`
with read-shim removal (#462), Phase 4 export/reviewer-compare/UX (#466);
Phase 5 docs closes with this amendment (constitution §IX amended, v2.2.0).
Full design, per-layer detail, and test strategy:
[`docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-06-30-no-information-representation-design.md`](../superpowers/specs/archive/2027-01-01-shipped-sweep/2026-06-30-no-information-representation-design.md).

### Consequences

- Good — one uniform, type-correct, standards-aligned representation across all
  field types; the numeric/date "not reported" gap is closed; exports render a
  clear label per disposition; FE/BE emptiness can no longer drift.
- Good — a required field answered "no information" now finalizes as a resolved
  answer instead of stranding the run.
- Bad — a cross-stack change (write-path contract + a data migration touching
  finalized history) and a residual blind-accept-all risk on AI abstentions,
  mitigated by UX (distinct rendering, excluded from silent bulk accept) rather
  than a blocking bare-null.
- Neutral — three codes only (not FHIR's fifteen); `ambiguous` status stays a
  needs-attention proposal (a noted future refinement).

## Validation

- `value_semantics` unit table (marker ⇒ filled; bare null ⇒ empty), shared
  FE/BE vector.
- Finalize-gate test: numeric resolved to `no_information` finalizes; bare null
  still blocks; an unaccepted AI marker does not satisfy the gate.
- Autosave no-regression (hydrated marker not re-POSTed on mount).
- Consensus (same code agrees, different codes diverge), dedup recency, export
  label rendering, and an `allowed_values`-scoped migration verified offline
  (`--sql`) both directions.

## Amendment: `no_information` becomes opt-in too (2026-08-29)

Migration `0062_allows_no_information` adds the third per-field flag, so all
three dispositions are uniformly flag-gated. The original "available on every
field" reading is retained as the DEFAULT (`server_default true`, and the same
`true` for every absent-key default), not as an invariant.

Why: PROBAST+AI 2.1.0 restores the instrument's own five-answer signaling scale
(Y/PY/PN/N/**NI**). With NI as a select answer, a separate marker button offers
the same concept twice on the same control — the duplication this ADR's
rejected option B exists to prevent, arriving from the other direction. Turning
the marker off on exactly those fields keeps one concept on one control.

Two consequences worth stating, because they read like contradictions:

- **An in-band `"NI"` is no longer always a retired disposition string.**
  `disposition_to_marker` now takes the field's flag and skips the rewrite when
  the field opts out — there, the string is the field's own answer, and
  rewriting it would erase a reviewer's answer into a marker the form does not
  render. NA/NE on the same field still normalize; the flag is scoped to its
  own disposition.
- **The scale absorbs the semantics rather than losing them.** `NI → Unclear`
  in `derived_judgment_service._SIGNALING_MAP` is the instrument's own reading,
  and the same result the marker path already produced — so derivation, export
  and the screen agree without a special case.

This narrows the ADR's scope; it does not supersede it. The marker remains the
only encoding of "no value, on purpose" wherever a field has no such answer,
which is every field in every other seeded template.

## Amendment (2026-10)

The AI output now speaks the marker directly instead of having it inferred from
`status = "not_found"`.

**What the model is offered.** Each field's output model carries
`absent_reason` with only the codes the field allows: `no_information` iff
`allows_no_information` and the field is not an uncertainty scale,
`not_applicable` iff `allows_not_applicable`. `not_evaluated` is never offered:
it records a reviewer's choice not to assess, which a model cannot make. The
property is omitted when no code is offered. An **uncertainty scale** is a field
whose option codes include `Unclear` (any case); its status has no `not_found`
and it is never offered `no_information`, because the scale's own answer is
Unclear.

**What is written**, by the first rule that applies
(`backend/app/services/ai_extraction/_candidates.py`):

1. An offered `absent_reason` becomes its marker `{value: null, absent_reason}`.
   A code the field does not offer is logged (`absent_reason_not_offered`) and
   never written; the answer falls through as if it were null.
2. An in-domain option answer is kept as the value whatever the status (for
   lists: non-empty, every item in the domain). PROBAST+AI's `NI` lands as `NI`.
3. An uncertainty scale's `not_found` stores the field's own `Unclear` code,
   exact case, never a marker (the write-time half of PRU-66).
4. Any other `not_found` becomes the `no_information` marker when the field
   allows it, else a bare `{value: null}`.
5. `found` / `ambiguous` lands the value as answered.

A marker or a `not_found` answer drops the confidence and keeps the reasoning.
A `not_applicable` marker keeps its cited quotes as evidence (they show why the
criterion does not apply); they are never sent to the entailment gate, which
judges found values only. A bare null or a `no_information` marker cites none.

## More Information

- Amendment design: `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-08-26-probast-ai-scope-coherence-design.md`
- Design spec: `docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-06-30-no-information-representation-design.md`
- Constitution §IX: `docs/reference/constitution.md`
- Emptiness oracle: `backend/app/services/value_semantics.py`
- Finalize gate: `backend/app/services/run_lifecycle_service.py`
