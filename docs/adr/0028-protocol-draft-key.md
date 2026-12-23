---
status: accepted
last_reviewed: 2026-12-23
owner: '@raphaelfh'
adr_number: '0028'
---

# Protocol drafts run on the deployment's Claude key, with a limit per person

> **Status:** Accepted · Date: 2026-12-23 · Deciders: @raphaelfh
> **Supersedes:** N/A · **Superseded by:** N/A

## Context and Problem Statement

The AI draft is the first thing a new project offers. Most people who open one have no AI key yet, so the button they need first is the one that sends them to Settings. The deployment can pay for the draft, but then its key is spent by anybody who may create a project.

## Decision Drivers

- A first draft works without a key.
- What one person can spend is bounded, and an owner can turn it off.
- Who pays is decided once, at the start, and never changes behind the person's back.
- Screening and extraction keep the engine and the key they have.

## Considered Options

- **A.** Drafts use the project's engine and today's key ladder (person, project, deployment).
- **B.** Drafts always use the deployment's Claude key.
- **C.** A person's or project's own key first; the deployment's Claude key otherwise, counted per person.

## Decision Outcome

Chosen option: **C**.

- **Which key.** `protocol_draft_engine.draft_engine` answers for the start and for the page. An own key or connection for the caller's engine runs that engine. Otherwise the draft runs on Claude with `PROTOCOL_DRAFT_MODEL`: on the person's or the project's own Anthropic key when there is one, else on the deployment's `ANTHROPIC_API_KEY`. No other key of the deployment is ever used for a draft. A retired engine or a broken connection is still an error: it is the person's choice to repair.
- **The limit.** Only drafts on the deployment's key count: `PROTOCOL_DRAFT_DAILY_LIMIT` (10) per person in any 24 hours, over all their projects. 0 turns the deployment's key off for drafts.
- **What counts.** `protocol_draft_uses` keeps one row per start, apart from the drafts, so deleting a project or a draft gives nothing back. A draft that failed counts, and so does one that waited in the queue until it expired. One that could not be queued does not.
- **The count is exact.** A start takes the project row, then the person's advisory lock, then counts and adds. Nothing that holds the person's lock asks for a project row, so two starts cannot wait for each other.
- **The promise is kept.** The draft's row says whether it may use the deployment's key. A draft that started on an own key which is gone when it runs fails with `MISSING_API_KEY`.

### Consequences

- Good: a new person gets a draft at once, and the most one can spend in a day is bounded: 10 drafts, each at most three requests and about 200,000 tokens.
- Bad: people whose engine ran on the deployment's OpenAI key now get their drafts from Claude.
- Bad: the pasted text of a draft on the deployment's key goes to Anthropic, which keeps requests to the default model for 30 days. An organization with zero data retention cannot use that model: set another one.
- The limit is per account. Somebody with several accounts has several limits; the per-minute rate limit and the provider's own spending limit are what is left then.

## More Information

- Related ADRs: [0021](0021-ai-run-grant.md) (an agent-started run never uses the deployment's key), [0027](0027-protocol-versions.md).
- Settings: [deployment reference](../reference/deployment.md#shared-across-all-services).
