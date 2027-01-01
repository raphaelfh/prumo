---
status: accepted
last_reviewed: 2026-12-29
owner: '@raphaelfh'
adr_number: '0032'
---

# The AI takes part in screening only in a role the team chose

> **Status:** Accepted · Date: 2026-12-28 · Deciders: @raphaelfh
> **Supersedes:** N/A · **Superseded by:** N/A

## Context and Problem Statement

An AI can read every title and abstract against the protocol's criteria. That can catch a wrong exclusion. It can also pull the person who answers, and a review must be able to say what the AI did.

Two older designs held one short rule each: "An AI verdict that changes an outcome without a human decision" is an anti-goal ([screening v1](../superpowers/specs/archive/2027-01-01-shipped-sweep/2026-10-23-screening-v1-ai-prescreen-design.md), section 2), and "No AI verdict counts as a human decision; no autonomous exclusion" ([roadmap design](../superpowers/specs/archive/2027-01-01-shipped-sweep/2026-12-20-puraite-roadmap-design.md), section 2). They say what an AI must not do. They do not say who lets it read, when its result may be seen, or how it is reported.

This record gives the rule for all of it. The [screening design](../superpowers/specs/2026-12-24-screening-rethink-design.md) describes the whole; [Screening architecture](../reference/screening-architecture.md) describes what is built.

## Decision Drivers

- The answer of a person must be their own, and the report must be able to say so.
- A colleague's answer must stay hidden while two people decide. An AI result must not tell of it.
- What was shown, to whom and when must be a stored fact, not a setting read afterwards.
- Every text sent to an AI costs somebody money, and leaves prumo.

## Considered Options

- **A.** The AI reads beside the people. Its result is shown after the person's answer.
- **B.** The AI reads, and its result is shown before the answer by default.
- **C.** No AI in screening.

## Decision Outcome

Chosen: **A**. Section IX of the [constitution](../reference/constitution.md) holds the rule, and it takes the place of the two anti-goals above.

**The roles.** The AI is off until a manager turns it on, sees what will be sent, how many records, which model and whose key, and agrees. It then reads the titles and abstracts beside one person or two people. It answers nothing: no outcome, no count of the review and no list of included records changes because of it. The one exception is AI only, at title and abstract, with conditions of its own: [ADR 0033](0033-ai-only-after-a-random-check.md).

**Hidden until the answer.** With one person deciding, a result is shown once that person has answered the record. With two, once they have answered and the record is decided or in conflict. A manager is no exception.

**One marked exception.** With one person deciding, they may ask for the result of one record before answering it (Show now). The mark is stored before the result is sent, and the answer that follows counts as given after seeing the AI.

**One person, AI first.** A team may choose this instead of "one person". Each record then comes with what the AI found, its match and a suggestion, and the records come by match. It is a choice of its own, with its own name, and the screen says that it counts as one person, that seeing the AI first can sway, and that the report must say so. The person still answers every record: no answer is chosen beforehand, nothing accepts a suggestion, and the AI excludes nothing. Every place given, finding shown and suggestion shown is stored, and Methods counts the answers after each and how many followed the suggestion. It is not the default, and it cannot be chosen with two people, whose answers must stay independent.

**Marks, not flags.** prumo stores each showing, with the person and the first time. Whether an answer came after is read from those marks and never copied to the answer, so the two cannot disagree.

**The match.** It is the model's own overall rating of the record, 0 to 100. The other rule is the mean of its ratings for each criterion. Which is used is part of what a reading is made from, so a change makes the stored readings outdated.

### Why hidden

The reason is independence and honest reporting. It is not that hiding is proven to give better answers.

- A wrong AI goes with worse answers, also from experts. In a study of 27 radiologists reading 50 mammograms, the very experienced were right in 82.3% of cases when the AI was right and in 45.5% when it was wrong ([Dratsch 2023](https://doi.org/10.1148/radiol.222176)). The study had no reading without the AI, so this is a difference between cases and not a measured fall.
- Answering first may lower the pull a little. In one study people who answered first agreed slightly less with the AI, and a gain in accuracy was not shown ([Fogliato 2022](https://arxiv.org/abs/2205.09696)).
- We found no study in screening that compares showing the AI's result before the answer with showing it after.

### Why a rating, and why this one

- Graded overall ratings ranked abstracts better than yes or no answers, and better than a baseline that asks a question for each criterion ([LGAR](https://doi.org/10.18653/v1/2025.findings-acl.412)). The figures come from the authors' own tuning set, and nobody there compared the overall rating with a mean of the criteria from the same reply.
- So prumo compares the two on public labelled reviews, with a rule fixed before the run: `backend/scripts/screening_match_eval/README.md`. It ran once, on 2026-12-29, with Claude Sonnet 5.6 at low effort: over six reviews the overall rating ranked better than the mean of the criteria (average precision 0.687 against 0.306), so it stays. Of 161 studies included in the end, the AI would have suggested Exclude for 2. The [report](../reference/screening-match-comparison.md) names its limits: it says nothing of records that pass title and abstract and fall at full text, and nothing of other models.
- The AI reads at low effort, the setting that was compared. The effort is part of the prompt version, so another effort makes a reading outdated.

### What the field asks

The joint position statement of Cochrane, Campbell, JBI and the Collaboration for Environmental Evidence asks that people stay in charge, that AI is used only where the rigour of the review is demonstrably not compromised, and that any AI that makes or suggests judgments is fully reported ([Flemyng 2025](https://doi.org/10.1002/cl2.70074)). Methods therefore counts what the AI read, the answers given before and after seeing it, and what the second look changed.

## Consequences

- Good: a review can say of each answer whether the person had seen the AI, from stored marks.
- Good: a wrong exclusion can be found. A record excluded without anybody having seen the AI, on which it found nothing against, is offered for a second look.
- Good: nothing is sent, and nobody pays, without a manager's consent, and never with the deployment's own key.
- Bad: a person who wants help before answering must ask record by record, unless the team chose AI first.
- Bad: under AI first the answers are not independent of the AI, and nothing later can tell what they would have been.
- Bad: with two people the figures on agreement and on the second look stay empty until every title and abstract has its outcome, for everybody. Read before and after one answer, they would tell what the AI found there.
- Bad: a change of the criteria makes every reading outdated, and reading again costs again.
- Bad: how well the match ranks the records of a given review is not known. prumo shows no accuracy figure.

### Validation

`backend/tests/integration/test_screening_ai_results.py` holds the rule of who sees a result, `test_screening_ai_differences.py` the second look, and `test_screening_ai_methods.py` counts the Methods figures a second way. `frontend/e2e/flows/screening.aiFirst.ts` follows one person through AI first.

## Pros and Cons of the Options

### B. Shown before the answer by default

A team that wants this can choose it by name (One person, AI first). It is not what the AI does unless chosen.

- Good: the person can start from the quotes.
- Bad: the answer is no longer independent, and nothing later can tell what it would have been.

### C. No AI

- Good: nothing to explain in the report.
- Bad: a wrong exclusion by one person stays unseen.

## More Information

- [ADR 0033](0033-ai-only-after-a-random-check.md): when the AI may decide alone.
- [ADR 0027](0027-protocol-versions.md): the versions of the protocol the criteria come from.
