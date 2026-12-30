---
status: accepted
last_reviewed: 2026-12-29
owner: '@raphaelfh'
adr_number: '0033'
---

# The AI decides alone only after a random check that a named manager accepted

> **Status:** Accepted · Date: 2026-12-29 · Deciders: @raphaelfh
> **Supersedes:** N/A (an exception to [ADR 0032](0032-ai-takes-part-in-screening.md)) · **Superseded by:** N/A

## Context and Problem Statement

[ADR 0032](0032-ai-takes-part-in-screening.md) lets the AI read beside people and answer nothing. Some reviews are not presented as systematic, and have more records than anybody will read. Their teams may want the AI to exclude records alone at title and abstract. How does prumo offer that without letting it look safer than it is?

## Decision Drivers

- A record the AI excludes is read by nobody. Nothing later in the review finds that error.
- What prumo says of the AI must be measured on this review, with its uncertainty.
- The report must be able to say what the AI excluded, on what ground, and who allowed it.
- A person must be able to overrule it, and to take all of it back.

## Considered Options

- **A.** Not offered.
- **B.** Offered with a warning.
- **C.** Offered after a random check, with a warning, once a named manager accepts the result.
- **D.** As C, and refused above a limit set by prumo.

## Decision Outcome

Chosen: **C**, for title and abstract alone, and only with a full-text step, where people read what the AI keeps.

**The check.** prumo draws a random order of all records nobody touched, and stores it at once with the reading each is judged by. People answer in that order, with every AI result hidden from everybody, until 10 are kept. Then prumo says how many of these 10 the AI alone would have dropped.

**What the AI may decide.** It excludes only on a criterion that speaks against the record, with a quote found in the text. It leaves to a person a record with more than half of the criteria unclear, a failed reading, one without an abstract, one whose text changed, a possible duplicate, and one with extraction or quality data. It decides only records of the order that was drawn: the check says nothing of others.

**Its decisions are not answers.** They are rows of their own, shown as "AI". A person's answer replaces one, and Undo brings it back. A manager can take all of them back, except where people already answered the full text. PRISMA and Methods count them apart, and Methods names the manager, the date and the figures.

**A removed copy.** When a copy that a person answered is merged into a record the AI decided, the record goes back to people: a person's answer to the same report counts for more. The exception is a record whose full text has an answer. There the AI's include stands, as an include by people would, since people have read the report itself.

### Why a check, and why random

How well an AI screens depends on the topic, the criteria and the model, so a figure from other reviews does not carry over. A draft of the RAISE guidance, open for consultation, asks for the same: study selection by a generative model "requires validation within the review" ([RAISE 3, draft of September 2026](https://osf.io/download/kd9q5/)). Random, because records picked by match or by a person say nothing of the rest.

It counts only kept records, since a dropped relevant record is the error that nothing repairs.

### Why 10, and a fixed stop

The bound is exact (Clopper-Pearson), one-sided, 95%. It is rounded up, so that it never says less than it is.

| Dropped of 10 | 0 | 1 | 2 | 3 | 5 | 10 |
| --- | --- | --- | --- | --- | --- | --- |
| "It could drop up to" | 26% | 40% | 51% | 61% | 78% | 100% |

- Ten is a compromise and not a proof. With 5 in 100 records relevant, 10 kept take about 200 answers; with 1 in 100, about 1,000. More would cost most reviews more than reading everything.
- The stop is fixed before the first answer. A person who may go on until the figure pleases gets a bound that is wrong more often than it says: in a simulation of going from 10 to 40 kept and taking the best, about 12 times in 100 and not 5.
- For the same reason a record is drawn once for the same criteria and model. A second check with others is possible, and Methods names every check, also those given up. With three independent checks, the chance that at least one bound is too low is 14 in 100.

### What 10 records cannot show

- That the AI is good. Without one error, it could still drop up to 26% of what these people would keep.
- That it is right. It is compared with the people of this review, who also err. The Handbook gives MECIR C39, which asks for at least two people working independently on what is eligible.
- Which kind of study it drops. Ten records cannot show that it fails on one language or one design.
- Anything of records added later, or of other criteria or another model.

### Why no limit is set

RAISE 3 asks for a threshold fixed beforehand for the task. prumo sets none, and here it departs from that draft. We found no number that a source supports, the draft itself says that methods for validation within a review are in their infancy, and a limit of ours would read as "safe" for everything below it. The manager sees the figure, ticks that nobody will read what the AI excludes, and signs. A team that has a threshold can write it in its protocol first.

### Why a warning, and not a block

The page says: "AI only is not accepted for a review presented as systematic. We found no guidance that accepts a general AI model as the only screener in such a review." This tells what we found. It does not say that somebody forbids it by name.

- The joint position statement of Cochrane, Campbell, JBI and the Collaboration for Environmental Evidence asks that AI be used with human oversight, that authors can show it does not compromise the rigour of the review, and that judgments it makes are reported ([Flemyng 2025](https://doi.org/10.11124/JBIES-25-00480)). For rapid reviews screened by one person it suggests the AI as a second one.
- The [Cochrane Handbook, 4.6.6.2](https://www.cochrane.org/authors/handbooks-and-manuals/handbook/current/chapter-04) (version 6.5.1) says of large language models that, as of mid-2023, sufficiently large and valid evaluations were not available. Eliminating records automatically by active learning is not recommended for Cochrane reviews.
- RAISE 3 says that work is still under way to settle whether a model as the single or only screener meets a sufficient standard.

prumo cannot know how a review will be presented, and scoping work, updates and teaching are honest uses. So it warns, before the choice and in Methods, and does not refuse.

**The exception the Handbook allows.** The same section accepts the RCT Classifier for excluding records. It answers one narrow question, whether a record is a randomized trial, with a threshold fixed for 99% recall. It learned from 280,620 records, was calibrated on 49,025 others, and was then tried on Cochrane reviews, where it kept 43,783 of 44,007 trials, 99.5% ([Thomas 2021](https://doi.org/10.1016/j.jclinepi.2020.11.003)). A general model that applies the criteria of one review has no such evidence, and 10 records do not give it.

### How it is reported

PRISMA 2020 asks for details of the automation tools used ([item 8](https://doi.org/10.1136/bmj.n71)), and, in the flow diagram, how many records were excluded by a human and how many by automation tools ([explanation of item 16a](https://doi.org/10.1136/bmj.n160)). Once the AI decided, the box of excluded records has both lines.

## Consequences

- Good: a team learns the uncertainty before it accepts it, on its own records.
- Good: each exclusion by the AI has a criterion, a quote and a way back.
- Bad: records are excluded that nobody has read, and some of them will be relevant.
- Bad: the check costs hundreds of answers where few records are relevant. A review with fewer than 10 records to keep can never finish one.
- Bad: with fewer than 10 records of the check left, nothing can be accepted, and people answer them. The figures over so few would tell what the AI found in a record before anybody answered it.
- Bad: under two people the acceptance makes one answer enough for each record.
- Bad: the warning will be read past by some. Methods repeats it where a reader of the review sees it.

### Validation

`backend/tests/unit/test_screening_ai_rule.py` holds the rule and the bound, and `test_screening_ai_check_hidden.py`, `test_screening_ai_only_outcome.py` and `test_screening_ai_only_figures.py`, in `backend/tests/integration/`, the hiding, the outcomes and the figures. `frontend/e2e/flows/screening.aiOnly.ts` follows one person and two people through it.

## Pros and Cons of the Options

### A. Not offered

- Good: nobody can misuse it.
- Bad: teams do it outside prumo, without a check, a trace or a line in the report.

### B. A warning alone

- Good: no work before it.
- Bad: nothing is known of the AI on this review, and the warning is all there is.

### D. A limit set by prumo

- Good: a bad result cannot be accepted.
- Bad: no source gives the number, and with 10 records even a perfect check leaves 26%.

## More Information

- [Screening architecture](../reference/screening-architecture.md): what is stored and which module decides.
- [The design](../superpowers/specs/2026-12-24-screening-rethink-design.md), section 6.
- Read for this record: the sources linked above. The position statement was read in full, the Handbook in section 4.6.6.2 and what it says of MECIR C39, the abstract of Thomas 2021, and RAISE 3 in the parts on study selection and validation.
- Not read: the note under the PRISMA 2020 flow diagram template (its explanation paper was), the MECIR manual itself, and RAISE 1 and 2.
