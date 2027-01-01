---
status: accepted
last_reviewed: 2026-12-27
owner: '@raphaelfh'
adr_number: '0030'
---

# A problem report sent by the AI tool, and a guide served by the MCP server

> **Status:** Accepted · Date: 2026-12-27 · Deciders: @raphaelfh
> **Amends:** 0021 · **Supersedes:** N/A · **Superseded by:** N/A

## Context and Problem Statement

People use prumo from AI tools. The AI is the first to see that a tool failed, that prumo cannot do what was asked or that a result is wrong. It had no way to tell the developers. The person had to leave the conversation and fill in the form in the app. There was also no guide on how to work in prumo that arrived with the connection. The [design](../superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-27-mcp-skill-feedback-design.md) covers both.

## Decision Drivers

- Nothing to install, and nothing to reconnect.
- The person reads the exact text before it is sent.
- A report sent because an article asked for it must be limited and harmless.
- No promise the server cannot keep.

## Considered Options

For the report:

- **A.** One `send_feedback` tool under the `read` scope. Chosen.
- **B.** A new scope for reports.
- **C.** A preview tool that returns a signed token, then a send tool.

For the guide:

- **D.** The MCP server serves it as a skill. Chosen.
- **E.** A plugin with the skill and the connector.
- **F.** Only the server instructions.

## Decision Outcome

Chosen options: **A** and **D**.

### The report tool

`send_feedback(type, summary, description)` is in this release.

- **Only `read` is needed.** Any signed-in user can report in the app, viewers included. A new scope (B) would make every existing connection reconnect before it could report anything.
- **Not read-only.** It stores a row and sends the text to the developers' issue tracker, so it is also open-world. It is neither destructive nor idempotent.
- **No project.** A report is about prumo, not about a project. The tool states all five rule fields, with `project_arg=None` and `role="member"`; no membership is checked, so it touches only the caller's own rows.
- **No preview token (C).** The client's approval prompt would show an opaque token instead of the report, and it costs one more call.
- **Limits on the server.** 5 calls per minute per credential, 10 reports per person in 24 hours (only reports sent by AI tools count; the app's form does not), an identical report within 24 hours is stored once, and text holding a prumo token or an `sk-` style API key is refused. Nothing else in the text is checked, other keys included.

### What the server cannot prove

The server cannot know that a person said yes, or that the text holds no article text, patient data or other reviewers' answers. It cannot make the AI offer only once, or only for a real gap. The tool is marked as needing user interaction; Claude Code documents an approval prompt for that mark, and other clients may show none. The visible text is the safeguard. Docs and copy say "asks you first", never "cannot send without you".

### The annotation policy of ADR 0021

Two tools are now open-world and ask for approval: `start_ai_run` and `send_feedback`. `start_ai_run` stays the only destructive one.

### The guide

The MCP server serves one skill file, `backend/app/api/mcp/skill/SKILL.md`, the same for every credential, to the clients that load connector skills. A plugin (E) is a second install and a copy that goes stale; it stays a later option, generated from the same file. Instructions alone (F) have no room for the flows, so the report rule also stays in the server instructions and the tool description for the clients that get no skill.

A test fails when the name, title, description or input schema of a tool (for a prompt, its arguments) changes, until `backend/scripts/mcp_guide_surface.json` is rewritten. A change in behaviour, results or prompt text does not fail it. Another test fails when the guide names a tool or prompt that is not registered. The first proves that somebody was told to read the guide, not that they read it.

## Consequences

- Good: existing connections and tokens can report without any step.
- Good: the report is inert in the issue tracker; the description goes into a code block.
- Bad: a read-only credential can now write one thing, a report.
- Bad: a client with no approval prompt can send a report that nobody read; the limits bound it.
- Bad: the developers cannot reply.
- Bad: the full guide reaches only clients that load connector skills.

## More Information

- ADR 0021, the `ai_run` grant and the annotation policy.
- `docs/how-to/connect-an-ai-agent.md`.
