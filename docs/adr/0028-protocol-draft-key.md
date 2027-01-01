---
status: accepted
last_reviewed: 2026-12-26
owner: '@raphaelfh'
adr_number: '0028'
---

# Protocol drafts run on a Claude key of their own, with a limit per person

> **Status:** Accepted · Date: 2026-12-23 · Amended: 2026-12-24 (the question before a draft), 2026-12-26 (another question) · Deciders: @raphaelfh
> **Supersedes:** N/A · **Superseded by:** N/A

## Context and Problem Statement

The AI draft is the first thing a new project offers. Most people who open one have no AI key yet, so the button they need first is the one that sends them to Settings. The deployment can pay for the draft, but then its key is spent by anybody who may create a project.

## Decision Drivers

- A first draft works without a key.
- What one person can spend is bounded, and an owner can turn it off. No path may spend that key without the limit.
- Who pays is decided once, at the start, and never changes behind the person's back.
- Screening and extraction keep the engine and the key they have.

## Considered Options

- **A.** Drafts use the project's engine and today's key ladder (person, project, deployment).
- **B.** Drafts always use the deployment's Claude key.
- **C.** A person's or project's own key first; the deployment's `ANTHROPIC_API_KEY` otherwise, counted per person.
- **D.** As C, but the deployment's key for drafts is a setting of its own that nothing else reads.

## Decision Outcome

Chosen option: **D**. With C the limit would bound the drafts, not the key: extraction and screening take `ANTHROPIC_API_KEY` as the last rung of their key ladder, with no limit, so setting it for the drafts would open it to every member for everything else.

- **Which key.** `protocol_draft_engine.draft_engine` answers for the start and for the page. An own key or connection for the caller's engine runs that engine. Otherwise the draft runs on Claude with `PROTOCOL_DRAFT_MODEL`: on the person's or the project's own Anthropic key when there is one, else on the deployment's `PROTOCOL_DRAFT_ANTHROPIC_API_KEY`. Only this module reads that setting: extraction, screening, key checks and agent-started runs never see it. No other key of the deployment is ever used for a draft, `ANTHROPIC_API_KEY` included. A retired engine or a broken connection is still an error: it is the person's choice to repair. For a choice of their own, the page offers the project's engine in one click.
- **What people see.** The start box names the model and, on the drafts' key, the limit. Settings, Integrations says that prumo pays for drafts, and only for drafts. Neither shows the key.
- **Which model.** `PROTOCOL_DRAFT_MODEL` is `claude-sonnet-5-6` and `PROTOCOL_DRAFT_EFFORT` is `low`, the owner's choice for what a draft costs. The effort holds for every draft on a Claude model that takes one, also on an own key. Extraction keeps `medium`; the AI match in screening has its own, `low` (`app/llm/prompts/screening_match.py`).
- **The limit.** Only drafts on that key count: `PROTOCOL_DRAFT_DAILY_LIMIT` (10) per person in any 24 hours, over all their projects. 0 turns the key off.
- **What counts.** `protocol_draft_uses` keeps one row per start, apart from the drafts, so deleting a project or a draft gives nothing back. A draft that failed counts, and so does one that waited in the queue until it expired. One that could not be queued gives its use back, and so does one that ends before its request is made: the key is missing or switched off on the worker, the engine cannot be used, or the person is no longer a manager. Such a draft is closed in the same transaction and can never run. From the moment the call begins the use stays taken, also when nobody can tell whether the request arrived.
- **The count is exact.** A start takes the project row, then the person's advisory lock, then counts and adds. Nothing that holds the person's lock asks for a project row, so two starts cannot wait for each other.
- **The promise is kept.** The draft's row says whether it may use the drafts' key. A draft that started on an own key which is gone when it runs fails with `MISSING_API_KEY`. One that may use the drafts' key still runs on an own key added since.

### Consequences

- Good: a new person gets a draft at once, and the most one can spend in a day is bounded: 10 drafts, each at most three requests and about 200,000 tokens, and 20 questions (see the amendment), each at most two requests and 30,000 tokens.
- Good: the most the drafts' key can cost depends on the number of people and the limit alone. `ANTHROPIC_API_KEY` stays what it was: whoever sets it opens extraction and screening on Claude to every member, without a limit.
- Bad: people whose engine ran on the deployment's OpenAI key now get their drafts from Claude.
- Bad: the pasted text of a draft on the drafts' key goes to Anthropic. The default model does not require 30-day data retention; what Anthropic keeps is on [its retention page](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention).
- The limit is per account. Somebody with several accounts has several limits; the per-minute rate limit and the provider's own spending limit are what is left then.

## Amendment 2026-12-24: the question before a draft

A draft of a short idea, over an empty protocol, may first ask the AI whether the idea is already an answerable question. When it is not, the draft ends with two or three questions to choose from and fills nothing ([design](../superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md) §4.2). This is a second call on the same key.

- **The call.** It runs in the draft's job, on the draft's engine and key, with `PROTOCOL_DRAFT_EFFORT`: at most 30 seconds (part of the job's 300), two requests, 6,000 output tokens and 30,000 tokens in all.
- **Its own limit.** 20 questions per person in any 24 hours on the drafts' key, apart from the 10 drafts. It is a constant in the code (`protocol_draft_uses.QUESTION_DAILY_LIMIT`), not a setting. When it is used up, the draft goes on from the person's words without asking. A question on a person's or a project's own key is not counted. `PROTOCOL_DRAFT_DAILY_LIMIT=0` turns the key off, questions included.
- **One table.** `protocol_draft_uses` keeps one row per draft and kind (`draft` or `question`), and each limit counts its own kind, under the same advisory lock of the person. The run takes that lock alone for a question, and lets it go before it writes the draft's row.
- **What gives a use back.** A draft use comes back as described above, and also when the draft ends with questions, since its own request is never made. The same holds when the draft is closed or passes its deadline while the question runs, or when no time is left for its own call. A question use, once taken, stays taken whatever happens.
- **A draft from a chosen question** is a new start: it takes a draft use and no question use.

## Amendment 2026-12-26: another question

The author of the last idea draft may ask for other questions and have the protocol drawn again from one ([design](../superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-24-protocol-ideation-design.md) §4.2). Both steps run on the limits above, on the same key rule.

- **A suggestion** is a question call: the call, the limit of 20 and the table of the amendment above. It takes no draft use. On the drafts' key, its start is refused when no question use is left (`PROTOCOL_QUESTION_LIMIT`); the run takes the use just before the call, and a failed suggestion keeps it.
- **A redraw**, from a chosen question or from the person's own words, is a draft: one draft use and no question use. One that is no longer offered just before its call gives the use back; one refused at the write keeps it, since the call was made.

## More Information

- Related ADRs: [0021](0021-ai-run-grant.md) (an agent-started run never uses the deployment's key), [0027](0027-protocol-versions.md).
- Settings: [deployment reference](../reference/deployment.md#shared-across-all-services).
