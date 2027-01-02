---
status: in_progress
last_reviewed: 2026-12-28
owner: '@raphaelfh'
---

# Search module: from the question to traceable records

> **Delivery, 2027-01-01:** Every slice shipped but `translate` and `handover`.
>
> **Status:** Approved 2026-12-24 (owner), ceiling prod · every slice in production on 2026-12-28 but `translate`, which waits for testers with access to the paid databases, and `handover`, which waits for a read that screening owns · sections 5 and 7 to 12 detailed after the approval by the spec gate, no change of scope · sections 5, 7, 8.2, 8.4, 8.8, 10 and 11 corrected on 2026-12-24, after the counting rule was run as a model · sections 4.1, 7, 8.4, 10 and 11 completed on 2026-12-25, after
> the review of the `builder` plan · sections 4.2, 5, 7, 8.5, 10 and 11 completed on 2026-12-26, after the review of the
> `registers` plan · sections 4.1, 5, 7, 8.6, 8.7, 10 and 11 completed on 2026-12-26, after the review of the `suggest`
> plan

## 1. Intent

A researcher goes from a question to a sound search, runs it in prumo or on the database's own site, and has the
records in the project with their origin traceable, in few steps. It works for a first review with no librarian
and for a team that arrives with a finished strategy.

**Reading taken of "extract the articles":** references with abstracts. Full texts stay in the existing full-text
step, after screening.

**Reverses** the ROADMAP non-goal "Direct database search and query builder". Open Access retrieval stays a non-goal.

## 2. Approaches

- **A. Assistant and copy.** prumo writes and translates the query; every search runs outside. Smallest, but nobody
  sees that PubMed skipped a term, and counts are typed by hand.
- **B. Strategy workspace (recommended).** Concept blocks checked on PubMed; PubMed and ClinicalTrials.gov run in
  prumo; for licensed databases a translated query, steps and file import; every search is logged.
- **C. One box.** The user types a question, AI searches open sources and ranks. Fast, but not reproducible, and the
  published tests found that generative searching misses most studies (Clark 2025, PMC12527500: median 91%).

All nine panel lenses chose B and asked for a smaller first version. An adversarial pass then changed: the count
rules (§5), the "as run" question (§4.2), the PubMed check (§4.1), the registers (§4.2) and the slice order (§8).

## 3. Goals, non-goals, anti-goals

Goals: three ways in (build, paste, log); no silent loss of a term or a record; PRISMA identification per source;
a search report that needs no retyping.

Non-goals now: Europe PMC, OpenAlex and other aggregators; Ovid, CINAHL, PsycInfo and IEEE translations (they can be
logged as "Other"); BibTeX and EndNote XML (of an NBIB file only the PMIDs are read); citation chasing; scheduled
reruns; a PRESS workflow with a second reviewer; automatic split of a PubMed result above 9,999; any licensed API, stored database password or scraping.

Anti-goals: the words "optimised", "validated" or "Cochrane compliant" in the UI; a translated heading shown as
checked when prumo cannot check it; our draft printed as the query that was run; AI that writes the whole query.

## 4. What the user sees

One sidebar item **Search**, group Review, before Articles, with two views: **Strategy** and **Sources**. The empty
state offers *Build a search*, *Paste a PubMed query* and *Log a search I already ran*. Prototype:
<https://claude.ai/artifact/RRHsfHLmAr3zSjhLEGo1Pr> (private to the owner).

### 4.1 Strategy

- Concept blocks: OR inside, AND between. The protocol gives the concept NAMES (population, index model, ...) and its
  keywords; its sentences are never turned into terms. With an empty protocol the user names the concepts.
- A term is a MeSH heading (exact lookup), a title/abstract word, or nearby words (`[tiab:~0]`). Nearby words can be
  chosen for any phrase of two words or more without `*`, when it is added and later on its row. Synonyms come from
  MeSH entry terms, with no AI and no key.
- Check: ONE whole-query PubMed call per edit, plus local rules for what PubMed does not report: fewer than 4 letters
  before `*`, quotes, brackets and operators inside a term. A phrase PubMed would skip is labelled "Not in PubMed's
  phrase index" with *Remove* and, only when nearby words are possible for it, *Match nearby words*. Counts per term
  load progressively and are cached for the day.
- Known articles (PMID or DOI), optional: first check that the article is in PubMed, then found or missed, and which
  concept misses it. Without them the report says "not tested".
- Limits are off; each one needs a one-line reason, printed in the report.
- Edits are saved by themselves. Only what is complete is saved: an unfinished item (an empty name, half a date, a term
  being typed) stays in its editor and does not hold back the rest.
- *Build a search* opens this view. It starts a new document only when the project has none; a saved strategy is replaced
  only through *Start over*, which asks first.
- *Suggest terms* (AI, optional): candidate terms only, never ticked, each checked in PubMed or MeSH, accepted one by
  one, with a generation snapshot. The user's own key (§9). A line beside the button says what is sent, and to which
  model. The box says *Suggested by AI*, names the model that made these candidates, and says that a count shows that a
  term finds records, not that it fits. *Add* puts the term in the draft and records the decision at once, before the
  save; if the save then fails or gives way to the other person's version, the decision stays and the page shows what the
  strategy really holds.

### 4.2 Sources

- **Runs here:** PubMed; ClinicalTrials.gov, with whole words only (it ignores `*` silently) and the concepts the user
  picks. Above 9,999 records or studies the run is refused with the way to narrow it. The limits of the strategy (dates,
  language, publication type, humans) are not sent to ClinicalTrials.gov, and the panel says so.
- **You run it:** Embase.com, Cochrane CENTRAL, Scopus, Web of Science, LILACS/BVS, WHO ICTRP, Other. A card has the
  query with Copy, the steps, then date (today by default), the count the site showed, one or more files, and *Did you
  change the query?* If yes, the user pastes the final text. "500 of 812 imported" until complete.
- A database without headings (Scopus, Web of Science) gets the heading as words, or drops it when the word is there.
- A search can be logged with "records not imported: reason" (ICTRP exports no format prumo reads).
- The existing imports ask for database and date and join the same log.
- *Run again* is a new run; only records not seen before become new articles. "Last searched 11 months ago" is shown.

### 4.3 Report

Per source: name, platform, kind, date, found, imported, exact text as run, what PubMed skipped, limits with reasons.
Then known articles, peer review (none, or name and date), published filters or reused strategies, other methods
(citation searching, contacts), AI use, and what was not searched. Copy as text and Markdown.

### 4.4 States

Loading (skeletons), empty (three ways in), not checked (PubMed unreachable, retry), importing, incomplete, failed
(retry on the same row), read-only (viewers see everything, no write action), older strategy ("Run with an earlier
strategy"). Phone: one column; uploads work, licensed exports are expected on a computer.

## 5. Records, counts, contracts

- `search_runs` (new) is one search in one source. It builds on the existing run and event tables; there is no second
  ledger. `article_sync_runs.source` keeps its meaning, the import **channel** (`pubmed`, `ris`, `zotero`,
  `clinicaltrials`): how the records came in, not where they were searched. `clinicaltrials` is the channel of a run made in
  prumo; a ClinicalTrials.gov file comes in by `ris`.
- **Sources** (CHECK list): `pubmed`, `embase`, `central`, `scopus`, `wos`, `lilacs` (kind `database`); `ictrp`,
  `clinicaltrials` (kind `register`); `other` with a label, its kind picked by the user.
- **Record ids.** Strong: PMID, NCT number, and the site's own number from the tag of §12. Weak: `zotero:<key>` and
  `fp:<hash>` of title, year, first author, journal and pages. When a row has the site's number and a PMID, the site's
  number is its id; in source `pubmed` the PMID is. The key is (source, label when `other`, id).
- **One id, two records.** An id already held by another article of the project, for a record that is not the same one, is
  stored with the next suffix (`#2`); so is a second equal fingerprint in one file. An article keeps the id it has in that
  source. The same check runs when an old run is given its search and when the source of a search is corrected.
- **Same record.** An id or fingerprint hit counts as the same record only when PMID or DOI agrees, or when no PMID or DOI
  contradicts it and the normalised title equals the article's title or the title the source gave with that id.
- **Same link.** One link can lead to many studies (the abstracts of a congress in one PDF, the home page of a journal). It
  joins a record only to an article with an equal known title (its own, or one its events keep), when no PMID, DOI, year,
  volume, issue, start page or family name of the first author, known on both sides, differs ("Vol. 03" is "3"; "N/A", or
  a link where the pages stand, is not known). The first such article wins, oldest first. The page of a study in
  ClinicalTrials.gov is that study's own: there the link is enough.
  In doubt the record is imported: a copy too many is in the project to be seen, nobody sees a lost study. The duplicate
  check offers such a copy only when the titles are alike, so not a translated or a very short one.
- **A join from before that rule** is judged again when its record comes back, in the same file or by its id. Two links that
  differ refuse it too, unless a PMID or DOI agrees. A refused one gives the record its own article, and its earlier events
  go with it: one record more in the project. With a search that is one copy less in PRISMA and the same number identified;
  without one, where the join was not counted as a copy, it is one more identified.
- **A register run** matches a study by its NCT number alone, held in source `clinicaltrials` by an article still in the
  project (suffixes included, oldest first): the register gives one number to one study. Never by title or link. Every event
  that has an article stores the number that was asked for (`nct`) and the key of the title the register gave
  (`title_key`), so that a later file is compared with that title also after the article's title was edited.
  `source_record_id` is the id the matched article already holds (`NCT...#2` stays `NCT...#2`), else the number: one article
  never gets a second strong id from a run. A study that is not asked for again, because its article has every field, keeps
  the title key stored before; without one it is asked for.
- **The id an event answers** is the PMID on channel `pubmed` and the asked NCT number on channel `clinicaltrials`; other
  channels have none. One expression gives it, for the retry, the progress, the records not returned and PRISMA. It is not
  the record id, which can have a suffix.
- **Seen before** = an article STILL in the project, found by the first of these that answers:
  1. **Position.** In a file the project already has (same hash, same number of records), the record at the same position is
     the same record, whatever search either run has.
  2. **Record id**, by the key above, in earlier events.
  3. For PubMed: PMID, then DOI. For RIS: PMID, then DOI, then "Same link". Zotero matches by its item key only.

  The first two read the events of withdrawn searches too. A record whose article was deleted is imported again.
- **One file has one source.** An import of a file that the project already has under a live search joins that search, also
  when another source is named; the answer and the dialog say so. To change the source, correct the search. From or to
  `pubmed` that is refused (422) once the search holds records, because the two number a record differently: withdraw it
  and import the file again. A withdrawn search is never joined: an unfinished import whose search was withdrawn goes on only with its own batches, and the same
  file picked again starts a new import.

**Counting rule for "identified".** Every article has exactly one origin; any other distinct record is a match at import.

```text
ev(a)     = events of runs of this project whose article is in this project, with a found status
            (inserted, updated, unchanged, duplicate_in_request, success, reactivated, skipped),
            from channel pubmed or from a run linked to a search
live      = the run has no search, or its search is not withdrawn
src(e)    = the search's source (with its label, in lower case, when `other`), else the channel
rid(e)    = source_record_id, else the PMID in the payload of old PubMed events
            weak = none, `zotero:...` or `fp:...`; events are ordered by processed_at, id
chan(a)   = lower(coalesce(a.ingestion_source, 'manual'))
own(a)    = channel pubmed, zotero or clinicaltrials: the first live ev of a on that channel
            channel ris: the live event that created a (`inserted`), when its run is linked to a search
            none of these, and a run whose search is withdrawn CREATED a (`inserted`, `success`): the first live ev of
            a on any channel
s(a)      = chan(a) when own(a) is empty, else src(own)
origin(a) = (s(a), first live strong rid of a in s(a), or none). With own(a) empty only `pubmed` and `clinicaltrials`,
            each both a channel and a source, can have one: an article from before the log, or moved here, that a file
            logged under that source matches

identified(s) = articles whose origin source is s
              + distinct live strong (s, rid) that are no article's origin
              + for each article with a live strong id in s: the largest number of distinct ids, strong or weak, that
                one run holds for it in s, minus its distinct live strong ids in s, never below 0
              + for the articles with only weak live ids in s: take the ids of the fullest run of each (the first run
                on a tie); count the distinct ones over s that are no article's origin id, where the origin id is the
                first of them when s is the article's origin source
```

So `identified_total` is never below the articles in the project and "duplicates removed" is never invented. Old projects
keep their figures, pinned by tests, with one accepted correction: a PMID linked to two PubMed articles counts both.
`reported_count` never enters. Groups without a search keep today's names and have no kind. "Records not found" leaves out
the runs of a withdrawn search, like every other figure. It counts PMIDs only; the studies ClinicalTrials.gov did not return
are listed on the row of their search.

**Naming a source later.** A logged import of a file that an earlier run of the project brought in without a search (same
hash) gives that run the same search. Naming the source later moves its articles to that source. The total changes only by
the matches of that file, which were not counted without a search, and by records another search of the same source already
holds.

**A suggestion run** (`search_suggestion_runs`) holds the concept, the strategy version, whether the page said that the
question is sent, the candidates with their counts, and the generation snapshot: provider, model, prompt version, whether
the question went, usage. The snapshot is stored just before the model call, with an empty usage, and completed at the end,
so a run that was killed still tells that text may have left. Decisions (`search_suggestion_decisions`) are append-only.
They tell what a person did; the strategy document alone tells what was searched. One run at a time per concept.

**The usage of a suggestion** is metered like every AI call, one row of `ai_usage_ledger` per model call, with a pass kind
of its own, `suggest`, not the `draft` of protocol drafts. The row holds no text and has no link to the suggestion run.

- **Screening session:** until `handover`, a record that matches an existing article is not a new article, as today. Then
  only "same record from the same source" is skipped, and the duplicate check is asked for after each committed batch:
  `needs = await DuplicateCheckService(db).request(project_id)`, commit, then `kick_duplicate_check(project_id)` when `needs`
  is true. It takes no article ids: every check covers the whole project. We expose `identified_by_source(db, project_id)`;
  they expose `articles_with_activity(...)`.
- **Protocol session:** we read `protocol_facts(db, project_id)`, which must be on `dev` before `builder` is planned; we
  expose `preview_search(query, sources, limit)` (per source, never summed) and `current_strategy(project_id)`. We write
  no protocol column.

## 6. Modules

Backend `app/services/search/`: `runs` (log and reads), `strategy` (one structured document per project, row version),
`render/` (pure: document + database → query and warnings; one small module per database, golden tests), `sources/pubmed`,
`sources/clinicaltrials`, `suggest` (AI). Frontend `components/search/`, component → hook → service → apiClient. The
npm translator of Bond University is not used: we hold a structure, so there is nothing to parse. (The protocol's text is
parsed since 2027-01-02, by a small reader of its own.)

## 7. Security, privacy, terms

- **Roles.** Members read. Reviewers and managers write, and only they call a route that spends the shared budget of
  NCBI, NLM or ClinicalTrials.gov. Correcting or withdrawing a search: its creator or a manager, because it changes the
  PRISMA figures. The answers, in this order: not a member 404, no reviewer role 403, no such search in the project 404,
  neither creator nor manager 403. The list of searches says what THIS person may do (`can_review` for the list,
  `can_retry` and `can_change` per row, all false for a viewer); the screen shows a write button only when it does.
- **Tables** `search_runs` and `search_strategies` follow `external_selections` (migration 0098),
  not `article_sync_runs`: RLS on in the same migration, one SELECT policy with
  `public.is_project_member(project_id, (SELECT auth.uid()))`, no write policy; `REVOKE ALL` from `anon` and
  `authenticated`, then `GRANT SELECT` to `authenticated`; the privilege manifest regenerated; revision id up to 32
  characters; working downgrade; head pin and round trip moved.
- **Ownership.** One new guard `search.runs.owned_search_run` (row in its project, 404 for missing and foreign alike,
  `for_update` for writers), listed in `backend/AGENTS.md`. A batch joins its sync run only through
  `ArticleSyncRunRepository.run_in_project` with the requester and the channel, which slice `ris` adds to its WHERE clause. Joining a search by its id refuses
  a withdrawn search, a search run in prumo and another source.
- **What a client may say.** Request schemas forbid extra fields. `run_here`, `source_detail`, `strategy_snapshot`,
  `created_by`, `withdrawn_*`, `corrections` and record ids are set by the server only. A register check or run names
  concepts and the version of the strategy; the expression, `query_text`, `query_origin` and `found_ids` are the server's too (422).
- **Queries stay private.** PubMed by POST. ClinicalTrials.gov and MeSH accept only GET, so the `httpx` and `httpcore`
  loggers go to WARNING and errors of these calls log the exception type, never its text. Fixed hosts, no redirects. The
  UI says which service receives the query: a heading that is looked up goes to the U.S. National Library of Medicine, a
  word to PubMed. No text of a query, a term or a known article is in a log, a span, an error or
  a cache key; tests with a marker cover the term counts, the known articles and the day cache too.
- **What the AI is sent is what the person was told.** The start carries whether the page said that the review question is
  sent. The job sends it only when that and the project's switch at that moment both allow it: the flag can only withhold.
  It also carries the engine (provider, model and connection, as one opaque value) that the page named. When another one
  would get the text now, the start is refused (409 `ENGINE_CHANGED`), with no run and no quota spent.
- **Whose key.** Suggestions run on a key of the person or the project. Neither the deployment's keys nor
  `PROTOCOL_DRAFT_ANTHROPIC_API_KEY`, which is for protocol drafts only ([ADR 0028](../../adr/0028-protocol-draft-key.md)),
  ever pay for one.
- **What managers see of a suggestion.** The project's audit log lists its model call as *Suggested search terms*: who
  asked, model, tokens and outcome. It does not show whose key paid, and never a term, a concept or the question.
- **Only the API reads the suggestion tables.** RLS is on with no policy and no client role has a privilege: a row names
  who asked, the connection and the tokens, which the API does not tell a viewer. The screen and the report read by the API.
- **A role lost during a suggestion** ends the run as lost access. After that nothing more is sent, to the model, MeSH or
  PubMed.
- **Budget.** One NCBI gate spaces the START of requests and is shared by searches, checks and imports. Quotas are per
  person, not per token, with `hit_shared`, inside the service, so `preview_search` is covered: 30 checks, 5 runs and 60
  term counts a minute. Every route also has its own `@limiter.limit`, above the person's quota. The web process and the
  worker use the same gate; the web client is built in one place, which tests replace. ClinicalTrials.gov has a gate of its
  own (another key, 1.5 s between starts), shared by the web process and the worker in the same way, and per person 10
  checks and 30 words a minute; its runs share the 5 of PubMed runs and retries. *Suggest terms*: 5 a minute and 30 an
  hour per person, and its checks spend that person's lookups and term counts. A request may use 40,000 tokens, so one person
  can spend at most 1.2 million tokens an hour of a key; nothing bounds a project as a whole.
- **Order of a route that calls out.** The role first, then what the call needs from the database, in one short session
  closed before the quota is spent and before any network call. A person without the role costs no call and no quota.
- **Strategy document.** Every text of it refuses U+0000 with 422, and the body has a byte cap (413) applied before it is
  parsed.
- **Transactions.** `preview_search` never commits, flushes or rolls back its caller's session. Import run before search
  row, always: the lock order of slice `runs` holds for a retry too.
- **Files.** The browser refuses above 25,000 records or 150 MB; the API bounds the bytes of a batch before parsing it.
  One server function keeps a URL only when it is `http` or `https`. Text of a file is never sent to AI.
- NCBI notice, MeSH and ClinicalTrials.gov credits visible. No email of a person is used: the contact address is the
  existing `NCBI_EMAIL` setting (its production value was not checked); without it the run answers 503 and says so.

## 8. Slices

Each slice is its own PR to `dev`, safe alone in production. Two manifests, because two slices wait on something no
agent can produce, and a manifest promotes only when all its slices have landed:

- **This run:** `ris | runs | sources | builder | registers | suggest | report`
- **Second run, when its input exists:** `translate` (the conversion ships in the protocol since 2027-01-02; what is left
  is its place in Sources), `handover` (waits for the screening session's `DuplicateCheckService` on `dev`).

Until `translate`, the licensed databases are already usable: their card takes the query the user writes or pastes, the
date, the count and the files. A translation that was not run on the site says so
(owner, 2027-01-02, replacing "Nothing shows a translation that was not tested"): the protocol converts the PubMed query
for each database, see `2027-01-02-search-per-database-design.md`.

### 8.1 `ris`: a file is imported whole (no migration)

| Id | Requirement | Acceptance test |
|---|---|---|
| R1 | Fields come from the tags of §12: title from the first `TI`, else `T1`, else `ST` (never `T2`, `T3`); abstract from all `AB` lines, else all `N2` lines, blank line between; authors from `AU` and `A1` in order, no repeats; year, journal and DOI as listed; a link in `SP` or `EP` is not a page; PubMed id only from the tag and under the condition §12 gives for that site | `risParser.test.ts`: one case per rule |
| R2 | A line with no tag, trimmed, continues the value above (one space). After `KW`, `AU`, `A1`, `UR` it is a new value | wrapped title and abstract whole; two keywords on untagged lines stay two |
| R3 | Read: one or two spaces before the dash, CR-only line ends, a leading byte-order mark. Text before the first `TY` and between `ER` and the next `TY` is outside a record: joined to nothing | cases for each, and the Ovid shape (record number before, journal and link lines after) |
| R4 | One `KW` line is one keyword; only `;` splits it | "Diabetes Mellitus, Type 2" stays one keyword |
| R5 | The placeholder title goes: a record with no title is refused and listed. Bounds: 100,000 characters for the abstract and for a raw value, 5,000 authors, 5,000 keywords, 200 tags; the other field bounds stay. Over its bound the title or the raw tags refuse the record. Any other field is left out (of authors and keywords only the long items), the record comes in, its raw tags keep the text, and the answer names record and fields. A batch where every record is refused is a result, not an error | API test: 5,200-character abstract, 3,000 authors, 1,000 keywords stored whole; each field over its bound left out and named, again after a resend; untitled refused; all-refused batch answers with its rows |
| R6 | A file goes in batches of 500 records (fewer when the bytes say so), one after the other, 120 s each, with progress. The first batch opens ONE sync run (channel `ris`: file name, hash, total) and returns its id; later batches send it with the position of their first record. Each record writes one event with its position; a position already written in that run is skipped, so sending a batch again is safe | 2,500 records, the answer of batch 2 is lost after a partial commit, *Continue*: no second article, none missing, with records that have no PMID, DOI or URL |
| R7 | The route's rate limit lets 25,000 records through (60 calls a minute); matching is one read per batch, not three per record | endpoint test; the batch service is asserted to run a fixed number of statements |
| R8 | The result adds up over batches: created, copies left out (in the project, or in the file itself), created without a field that was too long (one line with the fields), refused with file line and reason. A malformed tag line inside a record, and a file that is not UTF-8, are reported | dialog test |
| R9 | A viewer cannot start a PubMed import (check included), a Zotero sync or a retry: 403. A non-member keeps today's answer; status reads stay open to members. The Zotero route raises `AuthorizationError` after the member check, because its catch-all turns an `HTTPException` into 500 | endpoint tests per route: manager, reviewer, viewer, non-member |
| R10 | A Zotero collection is read page by page up to the limit (1,000 today). Every fetched key counts as seen, whatever its outcome; an error in the middle or a cut by the limit marks nothing as removed. The cut is stored on the run, returned by the status and shown | service tests: three pages with one failing item, 0 removed; page 2 fails, 0 removed; above the limit, the notice |
| R11 | A link that is not `http` or `https` is not stored as a link (the raw tag stays) | `javascript:`, `data:`, `ftp:` |

PRISMA does not read the new `ris` events in this slice: figures stay as they are (pinned by the existing tests).

### 8.2 `runs`: every import knows its search (migration)

`search_runs`: `id`, `project_id`, `created_by`, `source`, `source_label`, `kind`, `platform`, `searched_on`,
`query_text`, `query_origin` (`run_here`, `as_copied`, `changed`, `pasted`, `not_recorded`), `limits_note`,
`reported_count`, `source_detail` (jsonb: PubMed's reading and warnings, the register's data date), `strategy_snapshot`
(jsonb), `not_imported_reason`, `corrections` (jsonb, append-only: when, who, field, old value; at most 200 entries), `withdrawn_at`,
`withdrawn_by`, timestamps. Unique (`project_id`, `id`). CHECKs: source, kind, origin; a label only and always with
`other`; text present for `changed`, `pasted` and `run_here`; the two withdrawn columns together.
`search_runs` also keeps `found_ids` (jsonb, the ids a search run in prumo returned), so a retry or a resumed import uses the
same list. `article_sync_runs` gains `search_run_id` (with `project_id`, a deferred foreign key to that pair), `file_name`,
`file_sha256`. `article_sync_events` gains `source_record_id`. New indexes: sync runs (`project_id`, `search_run_id`),
events (`article_id`) and (`project_id`, `source_record_id`), one per profile key. The migration copies the
file name and hash that slice `ris` keeps in `failure_summary` into the new columns and LEAVES the JSON keys in place,
because the old code still serves while the new one starts. One SQL expression, defined once, reads the file hash of a run
(the column, else `failure_summary`); the four lookups by hash (continue, position, the file's search, "seen") use it, and
joining a run that has only the JSON keys fills its columns. Nothing else is backfilled; §8.4 ends this state.

| Id | Requirement | Acceptance test |
|---|---|---|
| U1 | PubMed, RIS and Zotero imports take an optional search: source, date, query, or the id of a search to join. A schema fault in it answers 422, and 400 on the Zotero route, as every refused body there today. PubMed by PMID defaults to `pubmed`, today. Without a search the import works as before and counts by today's formula; the dialogs offer "Several databases / not recorded". A Zotero retry keeps the search of the run it retries | integration test per path, joining by id included; the old request bodies still work with today's figures; retry test |
| U2 | RIS events carry the record id; a repeat in the same file, across batches, is `duplicate_in_request` | 10 records, 3 present, 1 repeated, 1 invalid: exact events |
| U3 | Record ids and matches follow §5 | two files with the same `ID` and different titles give two articles; two "Editorial" records in one file give two; two `other` sources do not collide |
| U4 | Before the import the browser sends the file's hash: a file already in the project is announced with its date. Importing it again under the same terms changes no article and no PRISMA figure, except for a record that was lost to an equal link (§5); naming its source for the first time moves the figures as §5 says. "Seen" names its search only when that search is live | integration tests with records that have no PMID, DOI or URL: import twice without a search and twice with one, `prisma` equal; the three directions of U4 below; and an unfinished file whose search was withdrawn, picked again under a new search |
| U5 | Identified follows the rule of §5 | all existing PRISMA fixtures equal, per source; one new case each: only a PubMed event on a RIS article; two articles with one record id; a Zotero re-sync under a database; one record by Zotero and then by RIS; an article moved to another project; a withdrawn search whose record another source holds; a deleted article; a RIS article with no search, then matched by a logged RIS file (2 identified, 1 duplicate); two rows of one CENTRAL file with one DOI (2 identified, 1 duplicate). Then one case for each state D1 to D8 below. In every case `identified_total` is at least the number of articles |
| U6 | A record whose article was deleted comes back with *Run again* and is counted once. Regression, already true: PMIDs imported before the log create no second article | integration tests |
| U7 | `identified_by_source(db, project_id)` returns source, label, kind, count, first and last search date, first and last import date. A search with no record found (its import wrote no event, or only failures and records not found) lends no date, label or kind. Import dates are the creation dates of the group's articles, with the dates of its live events only when their run has a search; a group with neither has none, so an old project keeps its Methods sentence. PRISMA and Methods read it; the UI has a name for every source and shows the label of `other` | contract test; `prismaSource` test over the whole list; API types regenerated |
| U8 | Tables and guard as in §7 | RLS test: a viewer reads, a non-member reads nothing, no role writes even if INSERT is granted again; 404 for a foreign search; forged fields refused |
| U9 | Correct and withdraw lock the row first; answers in the order of §7 | two writers at once keep both history entries; one case per role |

The smallest states that broke the first version of the rule, each one an acceptance case. "Editorials" are two records of
one CENTRAL file with no PMID, DOI or URL.

| Id | State | Expected |
|---|---|---|
| D1, U4 logged, then not | Editorials as CENTRAL, then the same file without a search | 2 articles, central 2 |
| D1, U4 slice `ris`, then logged | Editorials imported by slice `ris` (events with no record id), then the same file as CENTRAL | 2 articles, central 2 |
| D1, U4 a second source name | Editorials as CENTRAL, then the same file as Scopus | 2 articles, central 2, one search |
| D2 | One Embase file, two rows with one DOI, one with `U2` and one without | 1 article, embase 2 |
| D3 | PubMed creates P; an Embase file has `L1` (P by DOI) and `L3`; another Embase file has a different record with `L1` | 3 articles, pubmed 1, embase 3 |
| D4 | Zotero without a search; a CENTRAL file matches the article; Zotero again under Embase; the Embase search withdrawn | 1 article, zotero 1, central 1 |
| D5 | A record with a site number and no PMID or DOI; its title edited in prumo; the record again, in another file | 1 article, 1 identified |
| D6 same | Editorials without a search, then the same file as CENTRAL | total 2, ris 2 becomes central 2 |
| D6 up | PubMed creates P; a CENTRAL file without a search matches it; the same file as CENTRAL | total 1 becomes 2 |
| D6 down | Embase files `{E5}` and `{E1, E3}` without a search, `{E1, E2}` logged (`E2` has the DOI of `E1`), then `{E1, E3}` logged | total 5 becomes 4 |
| D7 | PubMed creates P; a CENTRAL file matches it; P moved away; the same file again; P moved back | 2 articles, pubmed 1, central 1 |
| D8 | A RIS article without a search, then a Zotero item with the same DOI under Embase | 2 articles, ris 1, embase 1 |

The dialogs guess the source from the file by the signatures of §12 and show it as an editable choice; the date is today
by default. For a known file with a live search they name that search and ask for nothing.

### 8.3 `sources`: the Search section, PubMed from a pasted query, logging a search

This slice ships the Sources view only: no Strategy view and no *Build a search* until `builder`.

| Id | Requirement | Acceptance test |
|---|---|---|
| S1 | "Search" in the sidebar, group Review, before Articles, shortcut F, in the URL and on the phone; empty state with *Paste a PubMed query* and *Log a search I already ran* | navigation tests; `/design-review` at 1280 and 390 |
| S2 | The PubMed client searches by POST (count, ids, PubMed's reading, phrases not found); the gate as in §7, in the web process and in the worker | client tests on recorded answers, 429 and timeout; Redis tests: a slow request does not delay the next start; the web client and the worker share the gate |
| S3 | Check a pasted query: count, PubMed's reading, skipped phrases, and local warnings (fewer than 4 letters before `*`, unbalanced quotes or brackets, an operator inside a phrase). An edit marks the result as outdated. Nothing is saved until *Run* | table test on the cases measured in the review (`hea*`, a stray quote, a phrase outside the index) |
| S4 | Run: at most 9,999 records, else refused with how to split by date. The search stores the text, PubMed's reading, the count and the date; the existing import job brings the records in, and a retry uses the stored ids. When the job cannot be queued after the search was saved, the search stays, its import is failed and can be retried, and the answer is a success that says so; a retry follows the same rule. Several imports of one project are followed at once, each to its own end. Such a search cannot be corrected, only withdrawn | integration test with a stubbed client; 10,000 is refused and nothing is written; NCBI fails in the middle, retry, all records are in and the count is the same; the queue fails after the save, for a run and for a retry; two imports, the second ends first, both refresh the project |
| S5 | Log a search: source, date, count, the query as the user ran it (`pasted`) or "I did not keep it" (`not_recorded`), then files, or zero results, or "records not imported" with a reason. *As copied* and *I changed it* arrive with `translate`: there is no translation to copy yet. After a lost answer the list is read again before a new try | form tests; API: a logged search needs zero results or a reason, a search with files is created by its first batch |
| S6 | Several files per search. Imported = records received minus refused, over the distinct files of that search; "500 of 812 imported" until equal, and a note when more arrived than the site showed | service test, with a deleted article and a repeated record |
| S7 | Correct a logged search from a fixed list of fields (the old value is kept) and withdraw one (its articles stay). A new count that would leave a search with neither records, zero results nor a reason is refused (422), and so is zero beside a reason | API tests by role: creator, manager, another reviewer refused; the refused counts |
| S8 | Every source has its label, kind, steps and export limit, with the page they come from. A limit or step with no page to cite is left out and the card says "Export limit not confirmed" | copy test over the whole list |
| S9 | `preview_search(query, sources, limit)`, read-only, per source, never summed; it takes the person and checks the reviewer role itself, and leaves its caller's transaction alone (§7) | contract test; a viewer is refused; a caller's pending write is neither committed nor lost |
| S10 | Quotas, route limits and privacy as in §7. The query never enters the browser's URL or storage | quota test with two tokens of one person; a test reads every search route and fails when one has no limit; a marker query never appears in stdlib or structured logs or spans, for all clients |
| S11 | *Run again* and "Last searched N months ago" | service and component tests |
| S12 | Notices, credits and "sent to PubMed" line | copy test |
| S13 | The PubMed dialog moves out of the screening folder; replaced code is deleted | knip in both modes, copy-key gate |

### 8.4 `builder`: from concepts to a checked PubMed query (migration)

`search_strategies`: one row per project, `document` (jsonb, typed schema with a version), `row_version`, who and when.
The document has a mode: `blocks`, or `text` for a pasted query, which is never turned into blocks (known articles then
answer found or missed, with no concept). This slice adds the Strategy view and *Build a search*.

Its migration also ends what §8.2 left open: it copies the file name and hash once more, for runs that the old code opened
after the migration of `runs`, then removes both keys from `failure_summary` (`import_id` stays), and the fallback goes out
of the one SQL expression.

| Id | Requirement | Acceptance test |
|---|---|---|
| B1 | Concepts proposed from the population and index model elements, the others one click away and off; the protocol's keywords are a pool the user adds to a concept; no protocol text becomes a term on its own | service test with full, partial and empty protocol facts |
| B2 | Terms: MeSH heading (with or without narrower headings), title/abstract word, nearby words. Nearby words can be chosen for any phrase of two words or more without `*`, when adding it and on its row | golden tests of the PubMed renderer, full literal strings, brackets around every group; component tests, one word and `*` refused with the reason |
| B3 | MeSH search and exact check on NLM's public service; synonyms from the entry terms | client tests on recorded answers; a made-up heading is refused |
| B4 | One whole-query check per edit, 800 ms after the last change; counts per term load after it and are cached for the day | hook test: ten quick edits make one call |
| B5 | A phrase outside PubMed's index is labelled so, with *Remove*, and *Match nearby words* when the phrase can be one | component test, with one word and with `*` |
| B6 | Known articles: in PubMed or not, found or missed, and by which concept. The whole query stands in its own brackets before the ids are added to it. The result is not stored; what `report` needs of it is decided in that slice | service test: found, missed by one concept, not in PubMed, not tested; the text sent for a pasted query with OR at the top level and for one with the humans limit; roles, with no call and no quota spent |
| B7 | Two people editing: the second save gets a conflict and sees the other version, no silent loss. A person's own save whose answer was lost is not a conflict, also after further edits. An older read never replaces a newer version on screen | API test on `row_version` and on the body of the 409; UI tests: conflict, lost answer, older read |
| B8 | Limits: publication dates, language, publication type, humans. Each needs a reason; both are printed in the query and in the report | API and renderer tests |
| B9 | The run keeps a snapshot of the strategy; "Run with an earlier strategy" when the query it gives changed. The list says so right after the save, after *Use theirs* and after a conflict, with no reload. A run started here appears in Sources as a pasted one does: its row takes the focus | service test; UI test through both views: run, edit, save, look at Sources |
| B10 | Reused strategy or published filter: a note with its reference | round trip test |
| B11 | `current_strategy(project_id)` for the protocol session: the query text and its version, for both modes | contract test |
| B12 | Table and roles as in §7 | RLS test as U8; a viewer reads and cannot save |
| B13 | File name and hash live only in the columns, as said above | migration round trip: a run with only the JSON keys, a run with both; a known file is still announced |

### 8.5 `registers`: ClinicalTrials.gov

| Id | Requirement | Acceptance test |
|---|---|---|
| G1 | Whole words only: a word with `*` is not sent, and the user is told and offered the full words | renderer test; panel test |
| G2 | The user picks which concepts go; each word is checked alone and an unknown one is marked | service test on recorded answers |
| G3 | One expression in `query.term`, `(a OR b) AND (c OR d)`; above 9,999 refused as in S4. The run stores the expression, the API version and the data date, and says that the register adds synonyms. A new worker job brings the studies in: official title (else brief), brief summary as abstract, first-posted date, study link, record id as §5 says; counted under registers. A retry asks only for the numbers with no answer. A study left out of the request because its article was complete, and whose article is gone or no longer complete when the result is written, is never recorded as not found: a retry asks for it | integration test with a stub; PRISMA shows registers apart from databases; retry after a partial import with an article deleted; the counting cases below |
| G4 | The screen says one register is not enough and points to WHO ICTRP | copy test |

Counting cases of this slice, all under `clinicaltrials`:

| State | Expected |
|---|---|
| The run; the article's title edited in prumo; a ClinicalTrials.gov file with the register's title and no link | 1 article, 1 identified |
| The run (official title); a file with the same number, the brief title and no link | 2 articles, 2 identified: by the "Same record" rule of §5 neither known title agrees. With the link of the study it is the same article: 1 and 1 |
| An article held as `NCT...#2`, matched by a run | 1 article, 1 identified |
| Run R1 creates the article and is withdrawn; a logged Embase file matches it with no record id; run R2 finds it | `clinicaltrials` 1, total 1 |

Code from before this slice does not know the channel. It would offer *Try again* on every register search, completed ones
included, and queue NCT numbers as PMIDs. So worker and web are updated together, and after this slice the way out of a
problem is a new version, not the old one. No false key is stored to please the old code.

### 8.6 `suggest`: terms from the user's own AI key (migration)

`search_suggestion_runs` (project, person, status, generation snapshot, candidates) and append-only decisions per
candidate. A worker job with polling, as the protocol draft does. A start that could not be queued closes only the run
it stored itself, and never one that a worker already has. A strategy that changed since the page read it is read again before the next press.

The same migration widens the CHECK on `ai_usage_ledger.pass_kind` by `suggest`, with the lock care of 0106: the ledger is
closed until the commit, and a lock not taken in 10 seconds fails the upgrade. All pending revisions
share one transaction: a failure leaves the revision that was deployed, and the locks of the earlier ones last until the end. An older web or browser lists such a row in
the audit log with the raw word.

An older web image does not start over this migration: roll forward. To go back, export the two tables and the `suggest`
rows of the ledger, stop web and worker, downgrade from the new image (this drops all runs and decisions and deletes those
ledger rows), then deploy the old images
([Deployment, § Rollback](../../reference/deployment.md#rollback)). The frontend alone may go back.

| Id | Requirement | Acceptance test |
|---|---|---|
| A1 | `assert_ai_kickoff` (role, then key) without the deployment key, in the check and in the job: the person's or the project's key, as elsewhere in prumo. No key: the button explains and leads to the settings, and the rest of the page works. The project's engine is retired: a manager gets the link to choose one, anybody else reads that a manager must | 403; 409 with no key; 409 when only the deployment key exists; the real job with only the deployment key and the key for protocol drafts set ends `MISSING_API_KEY`, with no call |
| A2 | The model receives the concept names, the terms in place and the question from `build_review_question`, which obeys the project's "send to AI" switch, never the protocol field, and goes only when the page said so (§7); the call is private in traces, with no SDK retries, an output cap and a time limit. It returns candidates per concept only; each is checked in MeSH or PubMed before it is shown. A heading that MeSH does not have and one that MeSH did not answer for are left out, and told apart with their numbers | stubbed model: a made-up heading is dropped and counted; the options of the call are pinned; a question the page did not announce is not sent |
| A3 | Nothing is accepted by default; accepted and dismissed are recorded with the generation snapshot (§5); the run shows the model that made its candidates; the report says AI was used | service test; a run killed during the call keeps its snapshot; report test |
| A4 | No product key, no real model call in tests | `ALLOW_MODEL_REQUESTS=False` |
| A5 | Each model call is metered with the pass kind `suggest` and has a name where a person sees the kind (the audit log) | migration up and down with a `suggest` row present; the ledger row of a run; the audit log shows the name |

### 8.7 `report`: search report, PRISMA per source, Methods

> **Changed 2026-12-28** ([plan](../plans/archive/2027-01-01-shipped-sweep/2026-12-28-search-report.md)): the report is a view of Reporting; P3 is met in Planning > Search; "not tested" and "not searched" (P2) became rules R9 and R14 of the plan.

The report is the third view of the Search section.

| Id | Requirement | Acceptance test |
|---|---|---|
| P1 | One read builds the report from the log. Per source, the identified count is the diagram's, from the same call. Found and imported are shown per search, labelled so, and not compared | test compares both |
| P2 | Sections: sources with dates and counts, exact text as run, skipped phrases, limits with reasons, known articles or "not tested", peer review, filters, other methods, AI use (AI was used when a suggestion run has a generation snapshot, also when it failed or was killed: the model, whether the question went, and how many terms were accepted, dismissed or not decided), sources not searched | golden Markdown |
| P3 | Peer review (none, or name and date) and other methods (citation searching, contacts) are edited on this screen and stored in the strategy document | API and UI tests |
| P4 | Copy as text and Markdown | component test |
| P5 | PRISMA diagram groups by name: databases (today's PubMed, RIS and Zotero groups included), registers, other. A project with no search looks as today | diagram test, old projects unchanged |
| P6 | Methods, per source: the dates of its searches and, when some records have no search recorded, their number and import dates too | golden test with a source that has both |
| P7 | ROADMAP (both mentions), `docs/reference` and an ADR (one search log on the sync tables, the counting rule, direct search is a goal) | docs gates |

### 8.8 Second run: `translate`, `handover`

`translate` (the conversion itself is now in `2027-01-02-search-per-database-design.md`; this is what is left for Sources):
a pure renderer per database with golden strings, *Copy*, "I ran it as copied" or "I changed it" (then the
final text is required); a card says that its translation was not run on the site until a
tester with access has run it. Headings are never claimed as checked; Scopus and Web of Science get words; Cochrane uses
`NEXT` for a phrase with truncation; BVS says what it cannot express and asks for Portuguese and Spanish terms.
`handover`: import stops skipping; only "same id from the same source" is not a new article; after each committed batch the
import asks for the duplicate check as in §5, and the check covers the whole project. Not started before
`DuplicateCheckService` is on `dev`.

## 9. Decisions of the owner (2026-12-24)

1. Approach B, in this order; "Search" in Review before Articles.
2. References with abstracts now; full texts after screening.
3. AI term suggestions on the user's own key only (read as in the rest of prumo: a person's or a project's key, never the
   deployment's).
4. Open: who has access to Embase, Scopus and Web of Science to run one test string on each and export one file. Blocks
   nothing since 2027-01-02: converted queries ship with the notice "Not run on the site".

## 10. States every screen must have

| State | Strategy | Sources | Import from file |
|---|---|---|---|
| Loading | skeleton of blocks | skeleton of rows; the register panel shows one while the strategy is read, never "Build a search first" | progress "3,000 of 12,000" |
| Empty | three ways in | "No search yet" and the ways in | drop area |
| Error | "Could not load", retry; edits are kept | retry per row | which batch failed, "at least N are in", *Continue* |
| Outside service down | "Not checked: PubMed did not answer", editing goes on | run refused, nothing written; the text names the service that was asked | not applicable |
| Service not configured, queue down | not applicable | "Searching is not available now", nothing written | not applicable |
| Saved, but the import could not be queued | a run started here goes to Sources, which says it | the row shows a failed import with *Try again*, and a line says that the search is saved; never "Nothing was saved" | not applicable |
| Answer lost (timeout, no connection) | "Not saved" and *Try again*, edits kept; the person's own save is never shown as someone else's. For a run, as in Sources | "The search may have been saved", and the list is read again before a new try. A check saves nothing: its lost answer is only "Not checked" | "at least N are in", *Continue* |
| Too many results, too many calls | count shown, *Run* closed with the reason | how to split; "Try again in a minute" | above 25,000 records or 150 MB: split the export |
| Working | "Checking"; result marked outdated after an edit | queued, importing 1,200 of 4,310, stalled | sending |
| Partial | terms not checked are marked | "500 of 812 imported"; records the service did not return are listed, under its name | refused records and unread lines listed |
| Seen before | "Run with an earlier strategy" | last searched N months ago | "This file was imported on 12 Dec", and the search its records stay under |
| Withdrawn | not applicable | row kept, struck, with who and when | not applicable |
| Leaving with unsaved text | leaving the section asks first, also with a conflict not answered | Back and Close ask first | not applicable |
| No permission | read-only, no write button, one line saying why | same: no *Paste*, *Log*, *Run again*, *Try again*, *Add file*, *Correct* or *Withdraw* | the button is disabled with the reason |
| Not found, not a member | the section's existing not-found page | same | same |
| Conflict | the other person's version, *Use theirs* or *Copy mine*. Closed without a choice: nothing is saved, and a bar stays with a button that opens it again | not applicable | not applicable |

*Suggest terms*: could not be read (its text and *Try again*; nothing starts without a state; during an open run, told
under its concept after three failed reads in a row, until a good one), no key (no line about what is
sent, since there is no model), waiting, failed with retry, access lost, nothing to suggest, candidates, a decision not
recorded (told under its concept, outside the box, with *Try again*), the strategy changed (the other version is read and
shown), the engine changed (nothing is sent; the line then names the new model). *Report*: loading, empty ("No search
logged yet"), error, ready.

## 11. Limits stated to the user

9,999 records per PubMed or register search; 25,000 records and 150 MB per file; the quotas of §7; PubMed's phrase index
is not the whole of PubMed; counts change every day, so the date is part of the result. When an answer is lost, prumo cannot
tell whether the search was saved: the person looks at the list, and withdraws a search that was logged twice.

Nearby words need a phrase of two words or more without `*`. An unfinished item of the strategy is not saved until it is
complete. Known articles are tested at the moment of the check, and the result is not kept.

Suggested terms come from a general AI model: up to 15 words and 5 headings per press. A count shows that a term finds
records, not that it fits, and nothing says that the list is complete. A heading that MeSH did not answer for is not shown.
A choice that could not be recorded is lost when the person leaves the page.

ClinicalTrials.gov reads whole words only and adds synonyms by itself. The limits of the strategy are not used there, and
nearby words are searched as a phrase, with its synonyms too.

What the counting rule cannot know, with the data the files carry:

- One record by Zotero and by RIS in the same source, on two different articles (for example because PubMed already had
  it), counts twice: this can invent a duplicate.
- A record exported once with the site's number and once with only a PMID counts twice.
- A row without an id, repeated in one file, counts twice: it looks the same as two records of one article.
- Records without a site's number, in different files, that land on one article count once.
- A file without a search and another export of it with other bytes are two results.
- Deleting an article also removes the matches it held.
- A record that joined, before the "Same link" rule, an article whose title or link was edited since may come in as a copy
  when its file is imported again.
- One study whose title is written in two ways, with no PMID or DOI, is two articles even with one link. The duplicate check
  does not offer the two when one title is a translation.
- Two studies to which a source gives one DOI are joined; so are two with one title and one link that differ only in their
  site numbers.
- A study brought in by a run and again by a file that has its brief title and no link counts twice, as two articles.
- The record number of a CENTRAL export is not known (§12): until a tester sends a file, its records count by PMID or
  fingerprint.

## 12. What each site writes in RIS

Read on 2026-12-24 in public samples and parser fixtures of open-source tools, because most sites do not publish their
tags. Test files are written by hand in these layouts, with made-up content. A tester's export confirms or corrects them.

| Site | Record id | PubMed id | Abstract, authors, title | Year, journal | Recognised by |
|---|---|---|---|---|---|
| Embase.com | `U2` | `C5` | `N2`, `A1`, `T1` | `Y1`, `JF`/`JO` | `UR` with embase.com |
| Scopus | `eid=` inside `UR` | `C2`, digits only | `AB`, `AU`, `TI` | `PY`, `T2` | `UR` with scopus.com |
| Web of Science | `AN` (`WOS:...`) | none | `AB` (wrapped, indented), `AU`, `TI` | `PY`, `T2` | `AN` starts `WOS:` |
| EBSCO | `AN` with `DB` | none | `AB` (may repeat), `AU`, `T1` | `Y1`, `JF` | `DP` = EBSCOhost |
| Ovid | `AN`, else `ID`, else `AN=` inside `L2` | none | `N2` or `AB`, `A1` or `AU`, `T1` or `TI` | `Y1`, `JF` | `DB` starts "Ovid", or `L2` with ovidsp |
| LILACS/BVS | `ID` (`lil-`, `biblio-`, `mdl-`) | `ID` that starts `mdl-`; a bare number only when `DB` is MEDLINE | `AB` per language, `AU`, `TI` (translations in `TT`) | `PY`, `JO` | `DP` with bvsalud.org; `DB` may name several databases in one file (a 15,899-record export is 52 MB) |
| ClinicalTrials.gov | `AN` (NCT) | none | `AB`, none, `TI` else `ST` | `Y1` | `SF` = ClinicalTrials.gov |
| CENTRAL | not found | not found | not found | not found | no guess |

Everywhere: DOI from `DO`, else a doi.org link in `L2` or `UR`, prefix removed, first one wins. Year is the first four
digits of `PY`, else `Y1`, else `DA`. Journal is `T2`, else `JF`, `JO`, `JA`, `J2`. `M1` is not an issue number in Embase.
`C2` and `C5` mean other things in ClinicalTrials.gov. No site was seen to write the search text in the file.
