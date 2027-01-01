---
status: accepted
last_reviewed: 2027-01-01
owner: '@raphaelfh'
adr_number: '0029'
---

# Certain duplicates are removed by rule

> **Status:** Accepted · Date: 2026-12-24 · Deciders: @raphaelfh
> **Supersedes:** N/A · **Superseded by:** N/A

## Context and Problem Statement

A review that searches several databases imports the same report more than once. Until now every possible copy waited for a manager. Many copies need no judgement: two records with one PubMed ID are one report. The [screening design](../superpowers/specs/2026-12-24-screening-rethink-design.md) (3.3, rules 10 to 13) takes the certain ones out before anybody screens.

A removal nobody asked for must not lose a person's work, and must be possible to see, undo and report.

## Decision Drivers

- Nobody reads a certain copy twice, and nobody has to approve it first.
- Nothing a person decided is changed by a rule.
- Every removal says who or what made it, and can be undone.
- PRISMA and Methods count from stored rows.

## Considered Options

- **A.** A person approves every pair, certain ones in one batch.
- **B.** Certain copies are removed by a rule; possible ones wait for a person.
- **C.** The rule removes everything above a similarity threshold that the team sets.

## Decision Outcome

Chosen option: **B**. A leaves a step before screening that asks for no judgement. C removes records on similarity alone, and the design leaves user-set thresholds out.

### What the rules remove

A project is checked whole, after each import and when a manager opens Screening and no check has run on today's rules. The rules are in `backend/app/services/duplicate_rules.py`. Two records are a certain copy when they have:

- the same PMID; or
- the same DOI, title similarity of at least 0.90, years at most one apart or unknown, and no conflict of first author or first page; or
- the same normalised title of at least 20 characters, the same year, first author, journal, volume and first page, all known, and no conflicting PMID or DOI.

A weaker match waits for a person. A correction or retraction notice is never paired with its article. A preprint and its article, or a conference abstract and its article, are never paired, except when the PMID or DOI is the same, and then they wait. Two conference records are never certain.

A portal such as LILACS gives one record for each language of the title. Two records wait, and are never certain, when the normalised title of one, of at least 20 characters, equals one whole translated title (RIS tag TT) of the other, the years are known and equal, the first authors share a name, and no known PMID or DOI differs. Two records that only share a translated title are not paired. The card says so, since the titles shown differ.

This was measured on 2026-12-27 on one LILACS export of 15,899 records. Of 599 such pairs with different links, 593 were true (99.0%, 95% interval 97.8 to 99.5). Splitting a TT value (0 of 11 true) and looking for one title inside another (2 of 22) were left out. One file is no proof for other portals. On that file the rule asks up to 723 questions; a quicker way to answer them would be a separate step.

A removal writes a verdict. It deletes nothing and merges no fields: the record, its files and its fields stay as they were.

### What a rule may never touch

- A record with a title and abstract answer that counts, a full-text answer or ruling, or extraction work: an answer somebody gave in a form (quality assessment included), a value the AI proposed there, or a published value. A form that was only opened, or that holds entries without an answer, is no work.
- A record in an active external selection, with a live link to a study, or in a suspected-overlap flag of any status.
- A pair a person has called different, or has reopened with Undo or Restore. Nothing is removed from the whole group of certain copies that holds such a pair.
- A pair whose latest verdict is already duplicate or different.

A record of the first two kinds is also the one kept. A copy goes only when it matches the kept record directly. Every article is in screening, so nothing is enrolled: the kept record already has its own assignment.

### Which record is kept

The first difference decides: extraction data, then a full-text answer or ruling, then a title and abstract answer, then any other protection of the list above, then a PDF, an abstract, a PMID or DOI, and last the oldest record. The rules and the groups use the same order.

An answer, an undo and a ruling take the article's key before any screening assignment, as the check takes the keys of the articles it writes about (`DuplicateRepository.lock_articles`). A deletion takes the article first and its assignments by cascade, so the two never deadlock.

### How a person answers

The pairs that wait are read as groups: records joined by waiting pairs, with one kept record and its copies. A manager answers a whole group: which copies are the same record as the kept one, and which are not. An answer to a group that changed since it was read saves nothing (`DUPLICATE_GROUP_CHANGED`).

Removing a copy that has work is not refused; it asks first. The answer comes back with the list of records it would affect (`DUPLICATE_CONFIRM_NEEDED`), and is saved only when the person confirms that exact list. It lists a removed copy with extraction data or a full-text answer, one that is selected outside prumo or in a study while the kept one is not, and a kept record whose extraction data may leave the included set.

A manager can also select two to five articles in a list and mark them as the same article, for copies the check did not pair. They are read as one group, each compared with the kept one, and answered by the same rules, with the same confirmation and the same Undo. The selection is in the address of the screen and is stored nowhere before the answer, so it waits for nobody and holds no copy out of a queue. An article that was already removed is refused (`ARTICLE_REMOVED_DUPLICATE`).

Any article can be compared this way, so the screen names a title and abstract or full-text answer only where the article has an outcome in that step or the manager answered it. Extraction work is always named. Accepted limit: the kept article is chosen as in a group the check found, with the most advanced work first, so which one is kept, and the question before the answer is saved, can still hint that an article was answered.

### How to undo and restore

- **Undo**, right after an answer or a Restore, puts back the ruling that stood before, and where there was none writes `cleared`, so the pair waits again. A removal by a rule comes back as the rule's. The new row carries the date and the name of whoever pressed Undo.
- **Restore** is in **Duplicates**, in the **Removed** panel, for a removal by a rule or by a person. It writes `distinct`: the record comes back and stays apart from the one it was removed for. The next check does not remove it again.

Every step appends a verdict; no row is edited or deleted.

### After a merge

- **Second look.** A decided record whose removed copy holds an answer on the other side reads as a conflict until somebody rules on it with the copy merged in. When that record is itself removed later, its ruling speaks for the copies it settled. Differences at title and abstract stop counting once the kept record has a full-text answer.
- **Hold-out.** While a group waits, a copy that matches the kept record directly waits outside the queue of a phase, as long as the kept one is in that phase. For this the kept one is chosen without looking at answers (extraction data, PDF, abstract, identifier, oldest); otherwise a colleague's answer would move records in somebody's queue and tell them of it. Nothing is held on pairs stored by a check of version 1, which stored them already moved, so the copy may share nothing with the kept record. The pairs of a later version hold until the next check replaces them, so a new rule version puts no copy back in a queue. It blocks nothing: a held copy can be opened and answered, and PRISMA counts it as not yet screened.

### Rule versions

Each removal stores the rule that matched, the rule version and the title similarity. Any change to what the rules answer raises `RULE_VERSION`. Version 2 changed the order that chooses the kept record, so each project is checked once more and its waiting pairs are stored with their original records. Version 3 (2026-12-27) reads translated titles, so each project is checked once more and may offer pairs that were not seen before; a pair a person settled stays settled. A translated copy therefore appears after a manager opens Screening or an import ends, not at the deploy. A check made under another version reads as outdated, and is run again when a manager opens Screening. A new version does not take back an earlier removal. Methods counts removals by rule and by a person, and names the newest rule version among the removals in force. PRISMA counts both as duplicate records removed.

### Consequences

- Good: certain copies leave screening without a step for anybody.
- Good: each removal can be traced to a rule and undone.
- Bad: what only the removed copy had, a PDF for one, is not moved to the kept record.
- Bad: PubMed import stores only the first publication type, so a congress abstract typed otherwise first is not seen as one.
- Bad: a record typed by hand is compared at the next check, not when it is saved.
- Good: extraction work, an answer, an external selection, a study link and an overlap flag are safe both ways. Work written before a check keeps its record; on a record the check just removed, opening a form and the first answer, proposal or final answer in one that was open are refused. An AI attempt under way on it stops before its next paid step and says why. A removed record that already has work still opens and takes answers, which are kept, and the AI still reads it; it is not finished, compared or published, since the review does not use it.
- Bad: the protection of a restored record ends when the other record of that ruling is deleted, since the ruling is deleted with it.
- Bad: a copy imported later can reopen a record on which the person who answers again already saw what the AI found. The answer given then counts as given after seeing the AI ([ADR 0032](0032-ai-takes-part-in-screening.md)).
- Bad: a translated title is known only for a RIS import, and is compared as the file wrote it: an HTML character reference in it matches nothing, nor does an accent stored as a separate character in only one of the two files. Making the two forms equal would also change which pairs the title rule calls certain, so it is a separate decision.
- Bad: when one translated title is shared by a crowd and is the title of another (more than 10,000 pairs), each record is paired with the first one it matches in the order that chooses the kept record, and with the first one in the order without answers that the hold-out uses, instead of with all. The limit is for one title, year and author name, not for the project. As the check finds them, the groups, the kept record, its direct copies and the held copies are the same as with every pair. Three things still differ above the limit:
  - Once the first record is removed, by a person or by a rule, the others matched that one and not the record it went into. They stay in the group, but some are no longer direct copies and are no longer held, also after the next check, which still counts the removed record as the first.
  - Between two checks the pairs stay as they were found. When a change puts another record first (extraction work, an answer, a PDF, an abstract), fewer copies are direct, or held, until the next check. A screening answer never changes which are held.
  - A record told apart from the ones it was paired with can leave the group without being asked against the rest, and a later check may ask it against another one.
- A check that fails, or is lost for 30 minutes, reads as failed. Nothing retries it; a manager asks again.

## More Information

- Related: [screening design](../superpowers/specs/2026-12-24-screening-rethink-design.md), [engine plan](../superpowers/plans/archive/2027-01-01-shipped-sweep/2026-12-24-screening-rethink-dedup_engine.md), [screen plan](../superpowers/plans/archive/2027-01-01-shipped-sweep/2026-12-24-screening-rethink-dedup_screen.md).
