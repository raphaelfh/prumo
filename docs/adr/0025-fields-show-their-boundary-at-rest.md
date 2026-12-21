---
status: accepted
last_reviewed: 2026-12-21
owner: '@raphaelfh'
adr_number: '0025'
---

# Fields show their boundary at rest

> **Status:** Accepted · Date: 2026-12-21 · Deciders: @raphaelfh
> **Supersedes:** the borderless-controls part of `docs/superpowers/specs/2026-09-13-borderless-density-pass-design.md` · **Superseded by:** N/A

## Context and Problem Statement

The borderless density pass gave settings and protocol forms a `quiet` field
variant: transparent border, transparent fill, hover fill only. On the Protocol
Eligibility screen an empty Population field was invisible, "Add inclusion
criterion..." read as body text, model fields clipped their content behind a
bare scrollbar and labels sat right-aligned in a wide gutter. The field
boundary and the hairline divider were also the same token (`--border` =
`--input`, 1.27:1 on white), so no field could ever meet WCAG 1.4.11.

## Decision Drivers

- An input must look like an input before anyone touches it.
- Contrast for boundaries (3:1) and status text (4.5:1) is measurable, so it
  should be gated.
- Dense, flat settings pages stay dense: change affordance, not rhythm.

## Considered Options

- **A.** Keep `quiet`, add a stronger hover and focus.
- **B.** One field look everywhere: resting `--input` boundary, `size` axis.

## Decision Outcome

Chosen option: **B**. `--input` is split from `--border` and tuned to >= 3:1 on
background, card and muted in both themes; the status tokens reach 4.5:1 as text
and as fill. `Input`, `Textarea` and `SelectTrigger` share one look with a
`default | sm` size axis; `quiet` is deleted and 67 call sites moved to
`size="sm"`. `Textarea` auto-sizes. Labels are left-aligned in a 9rem gutter.
Gates: `frontend/test/tokens.contrast.test.ts` and the `field-affordance` rule
of `scripts/fitness/check_ui_primitives.py`. Rules: `frontend-ux` § 9.

### Consequences

- Good — Every field is visible at rest, in both themes, and never clips.
- Bad — Settings pages carry more ink than the borderless pass intended.
- Bad — `rounded-lg` (8px) fields sit beside `rounded-md` (6px) buttons.
