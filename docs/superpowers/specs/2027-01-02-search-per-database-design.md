---
status: in_progress
last_reviewed: 2027-01-02
owner: '@raphaelfh'
---

# A search query for each database

> **Status:** approved 2027-01-02 (owner), ceiling prod. Replaces, in the 2026-12-24 search spec, the rule that
> nothing shows a translation that was not tested.

## 1. Intent

In Protocol > Searches a researcher picks the usual databases in one click each, and keeps one query per
database. They write the PubMed query and prumo converts it for the others, so nobody rewrites it by hand five times.

**Owner's rulings.** (1) The usual databases are suggested, never prefilled. (2) The converter ships before a test on
the paid sites, and each converted query says it was not run there. (3) It converts from PubMed only.

**Goals:** nothing lost silently; same text in, same text out; a text a person edited is never replaced without asking.
**Non-goals:** AI; Ovid, EBSCO and ProQuest syntax; CINAHL, PsycInfo, IEEE (written by hand); converting back to
PubMed; running a converted query; the Search view and the search report.
**Anti-goals:** the words "validated" or "optimised"; a converted query that looks tested.

## 2. Approaches

- **A. A new structured field beside `search_strategy` (chosen).** `search_strategy` stays the PubMed text, so versions,
  the save from Search and the comparison do not change.
- B. One text with headings, parsed into tabs. Fragile: a person's heading breaks it, and it has no place for the origin.
- C. A table of queries. Needs its own versions, clashes and restore, which the protocol already has.

The converter is TypeScript, in the browser: it works on text not yet saved and needs no request.

## 3. Data

`protocol_metadata.database_queries`, a map from the database name to one entry. JSONB, so no migration.

```text
{"Embase": {"query": "...", "state": "converted", "base": "1f0c..."}}
```

- `state`: `written` (by hand), `converted`, `edited` (converted, then changed by a person).
- `base`: fingerprint of the PubMed query it was converted from; `""` for `written`.
- Write bounds (`ProtocolMetadata`): at most 20 entries, name 1 to 120 characters, query 1 to 50,000, base at most 32,
  200,000 characters of query in all. The page's own rule names the database. A server message names neither the database nor the text: the place of the error tells
  which entry, and the save from Search masks it, as for any key the caller made up. Defaults: `state` `written`, `base` `""`. Unknown keys are refused.
- Canonical read: a missing `state` or `base` takes its default, an unknown key of an entry is ignored, an entry without a text
  query or with a blank one is left out; no entry equals no field (`{}`). Key order never counts as a change.
- A save of another field leaves the stored map exactly as it is: it is written only when it is edited itself.
- The map is one value, as a list is: two people who change it clash, and the clash view shows each database's text on both
  sides before the choice. The text not chosen stays in the versions. On the form it is one value too: names hold dots.
- Registry: kind `queries`, section `searches`, right after `search_strategy`, not needed, draft rule `never`.
  `ProtocolFieldValue` gains `dict[str, dict[str, str]]`. 69 fields; `keep` holds up to 69.
- An MCP write replaces the whole map, as for any metadata key, and `{}` clears it; the tool's text says both.
- A restore brings back the map of that version: one from before this field removes the queries, and the restore's change list
  shows each one leaving.
- Same database: two names are one database when `sourceOfName` gives the same source, and for `other` when the trimmed
  names match without case. One rule (`databaseId`), used by the chips, the menu and the tabs.

An API that does not announce the key (`undefined` in the read) gets the page as it was: no tabs, nothing sent.
A rollback leaves the key stored and unread; merges keep it. **Order:** roll back the page before the API. With the API back first, a new page
still open is refused when it saves this field, until it is reloaded. A restore of a version from before this field takes the
queries away, and an old page does not show that in its change list; they can be recovered from the version before it.

## 4. The page

**Databases.** Under the field, for who can edit: "Usual for this type of review", one chip per usual database that is
missing, and "Add all". Nothing when all are there. The chips follow the type on screen. They replace the "usual" option of
the "Insert a starting text" menu; the shortcut of two databases and "choose a type" stay there. The note on trial
registers goes under the chips. The same chips show in the Databases field of the Search view's panel. Adding never duplicates a database written another way ("MEDLINE (PubMed)").

**Search strategy.** With no other database and no entry, the field as today. Otherwise tabs: first PubMed, marked "Base
strategy", then each database of the list in its order (one written two ways has one tab), then every entry left without a tab,
marked "Not in your databases", with "Remove", which asks first. So no stored text is ever out of sight.
`database_queries` has no block of its own: the strategy's block draws both fields and the element both ids lead to. A tab with no query says so with a muted mark, read aloud too.

| State of a tab | Shown |
| --- | --- |
| No query, editor | Empty box and "No strategy for X yet. Write one, or convert it from PubMed.", button "Convert from PubMed" |
| No query, no converter for X | Empty box and "No strategy for X yet. prumo does not convert for it: write it here." |
| No query, reader | "Not specified" |
| PubMed text empty | The button is off, with the reason "Write the PubMed strategy first." |
| PubMed text cannot be read | Error under the button: "Could not read the PubMed strategy near "...". Nothing was changed." |
| `converted` / `edited` | "Converted from PubMed[, then edited]. Not run on the site: check it there before you search." |
| Headings in the text | Embase: "N headings to check". Scopus and Web of Science: "Headings became words"; LILACS: "N headings search without their narrower terms: add them" |
| Parts not converted | "N parts were not converted. They are marked ⟦ ⟧ in the text: write them for this site or delete them." |
| `converted` or `edited`, and `base` is not today's PubMed query (empty and unreadable included) | "PubMed changed after this was converted." with "Convert again" (off as above) and "Keep this text" (only with a readable PubMed query) |
| A clash waits, a save or an AI draft runs | The convert buttons are off, as the page's other writers |

- "Convert from PubMed" or "Convert again" over a `written` or `edited` text asks first (alert dialog: keep / replace).
- "Keep this text" sets `base` to today's and `state` to `edited`, so no later conversion replaces it without asking.
- On the PubMed tab, "Convert for the other databases" fills every convertible tab that is empty or `converted`, and
  leaves the rest; a toast names what was filled and what was left. Every bound of section 3 is checked on the result first: over
  one, nothing at all is written and the toast names the limit.
- Typing turns `converted` into `edited`; clearing the box removes the entry.
- **A text cut and pasted back keeps where it came from.** While the page is open it remembers the last entry cleared by hand in each
  tab. The next text in that tab is `edited`, with the old `base`, when the cleared entry was `converted` or `edited`; so an undo
  does not lose "Not run on the site". It is forgotten on a save, a discard or a restore, and when the tab has an entry again. "Remove" is not remembered.
- Clearing the box of a database not in the list leaves its tab open, empty and with the cursor, until the person opens another tab or
  saves. Typing goes on in the same tab.
- "Headings became words" is judged from today's PubMed text, not from the one that was converted: a known limit, when PubMed changed since.
- It is a form edit like any other: the page's Save, the clash choice, versions, restore and the change list apply.
  "Go to field" is always the document for this field, and opens the first tab with an error, else the first that
  differs from what is stored, else the first with a query.
- Reader: same tabs, read only, notices without buttons.

**Outputs.** Word and PROSPERO: after the search strategy, one labelled block per stored query, with "converted from PubMed,
not run on the site" when it is so, and uncut. Nothing when there is none (unlike other fields, which print "Not yet decided"):
the database simply has no query yet. Whether PubMed changed since is told on the page only, since the files do not read queries. The change list and the amendments table print
database by database, with the state in words; a change of state or base alone is told in words. An amendment cell keeps
its 4,000 characters and says where the rest is.

## 5. The converter

`convertFromPubmed(text, target)` is pure: `{ok: true, query, notesLeft} | {ok: false, near}`.

`fingerprint` is a synchronous hash of the query found in the text, spaces collapsed: a changed note is not a changed query.

**Finding the query.** The field may hold notes. Lines are kept from the first to the last one that has a field tag, a
quoted phrase beside an operator, or an operator alone; a title above the whole query is dropped, with or without a colon: PubMed, MEDLINE,
PubMed (MEDLINE), MEDLINE (PubMed), MEDLINE via PubMed, Search,
Search strategy, PubMed search, PubMed strategy, PubMed search strategy, MEDLINE search strategy. The rest are
notes: they stay in PubMed, and the toast says so. Numbered lines (`#1 ...`, `#3 #1 AND #2`) are resolved into one query
(the last line). With no line kept it is an error near the first line.
Also of the query, and an error when nothing joins it: a line in parentheses that holds an operator, in any case; a line of a few
words without sentence punctuation that starts with `NOT`; and a line directly above a query that begins with unquoted words, when it is a
few words or holds an operator, with no sentence punctuation: a line break may have cut a phrase there.
A line that starts with "Not", "And" or "Or", with one capital, or with "not" or "and" in small letters, goes on after it and has no tag, quote, parenthesis or line reference may be a note or a part
of the query, so it is an error near that line; with sentence punctuation it is a note.

**Reading.** `AND`, `OR`, `NOT` in capitals or small letters between terms. PubMed reads from left to right, other sites
do not, so every mix of operators is printed with parentheses. An unbalanced parenthesis, an unknown tag or a term
after a term with no operator is an error near that place, except that words before one tag, on one line, are one phrase. Unquoted
words never join across a line break, so a label line ("Intervention") is an error, never part of a phrase. A word with no letter
or digit (a bullet, a dash) is not part of a phrase; a `*` glued to a word or to its quotes is truncation.

**Printing**, by kind of term:

| Term in PubMed | Embase.com | CENTRAL | Scopus | Web of Science | LILACS (BVS) |
| --- | --- | --- | --- | --- | --- |
| `"heart attack"[tiab]` | `'heart attack':ti,ab,kw` | `"heart attack":ti,ab,kw` | `TITLE-ABS-KEY("heart attack")` | `TS=("heart attack")` | `tw:"heart attack"` |
| `"heart attack*"[tiab]` | `'heart attack*':ti,ab,kw` | `(heart NEXT attack*):ti,ab,kw` | `TITLE-ABS-KEY("heart attack*")` | `TS=("heart attack*")` | `tw:(heart AND attack*)` |
| `statin*[ti]` | `statin*:ti` | `statin*:ti` | `TITLE(statin*)` | `TI=(statin*)` | `ti:statin*` |
| `statin[ab]` | `statin:ab` | `statin:ab` | `ABS(statin)` | `AB=(statin)` | `ab:statin` |
| `statin[ot]` | `statin:kw` | `statin:kw` | `AUTHKEY(statin)` | `AK=(statin)` | `tw:statin` |
| `"a b"[tiab:~2]` | `(a NEAR/3 b):ti,ab,kw` | `(a NEAR/3 b):ti,ab,kw` | `TITLE-ABS-KEY(a W/2 b)` | `TS=(a NEAR/2 b)` | `tw:(a AND b)` |
| `"X"[mh]` | `'x'/exp` | `[mh "X"]` | words, as `[tiab]` | words, as `[tiab]` | `mh:"X"` |
| `"X"[mh:noexp]` | `'x'/de` | `[mh ^"X"]` | words | words | `mh:"X"` |
| `"X"[majr]` | `'x'/exp/mj` | `[mh "X" [mj]]` | words | words | `mj:"X"` |
| `"X"[majr:noexp]` | `'x'/mj` | `[mh ^"X" [mj]]` | words | words | `mj:"X"` |
| `NOT` | `NOT` | `NOT` | `AND NOT` | `NOT` | `AND NOT` |

- **Distance.** PubMed, Scopus and Web of Science count the words between; Embase and CENTRAL count the distance, so one more.
- Terms of one `OR` with the same field share it in Scopus, Web of Science and LILACS: `TS=(a OR b)`.
- **LILACS** has no proximity and no truncation in quotes, so those become `AND` (wider, nothing lost). Its headings do not bring
  the narrower ones, which PubMed does: its tab says "N headings search without their narrower terms: add them".
- An apostrophe is an error in Embase: the word is cut there and truncated (`Crohn's` is `crohn*`). Curly quotes are read as
  straight ones. With fewer than 3 characters before the apostrophe (`O'Brien`) the whole term is a mark, and so on any site that truncates there.
- Words before one tag without quotes, on one line (`heart attack[tiab]`), are read as a phrase.
- Sources, read 2027-01-02: Elsevier's Embase help and Scopus search tips, the Cochrane Handbook, the PubMed help, and guides
  of UW, UConn, Utrecht, UCL, DCU, APU and RefHunter. Not seen in an official page: `W/n` inside `TITLE-ABS-KEY`, `/mj` alone,
  the field after a `NEAR` in parentheses. The help of Cochrane, BVS and Web of Science refuses automated reading.

- `[tiab]`, `[tw]`, `[all]` and no tag are searched in title, abstract and keywords. `[ti]` and `[ab]` keep their field.
- A heading turned to words is put in reading order: "Arthroplasty, Replacement" is "replacement arthroplasty".
- With three or more parts it is its parts joined by `AND`: `("health knowledge" AND attitudes AND practice)`; reversed, it would be a phrase nobody writes.
- As words, a heading loses a trailing "as topic": "Randomized Controlled Trials as Topic" is "randomized controlled trials".
- `"Humans"[mh]` and `"Animals"[mh]` (Human and Animal too) and "Aged, 80 and over", in any form, are never words on Scopus and Web of Science: a mark wherever they stand, as the word would narrow the search.
- The other check tags there (Adult, Aged, Middle Aged, Young Adult, Adolescent, Child, "Child, Preschool", Infant, "Infant, Newborn", Male, Female, Pregnancy)
  are a mark too, unless they stand in an `OR` with at least one term that is not a check tag: there, as words, they only add records.
- `"Animals"[mh]` and `"Humans"[mh]` in Embase are `'animal'` and `'human'`.
- **Not converted**, printed `⟦not converted: original⟧` in its place: dates, languages, publication types, subheadings,
  any other tag, proximity of more than two words, and, on a site without headings, headings inside what `NOT` removes
  (as words they would remove wanted records). The site refuses the mark, so it can never run unseen.
- **Under `NOT`, these parts are a mark too, whole,** since they would find more on the target than in PubMed: on Embase, words with an
  apostrophe; on CENTRAL, truncated words with an apostrophe; on LILACS, `[ot]`, proximity, truncated phrases and truncated words with an apostrophe.

## 6. Errors and limits

- No request, no new endpoint, no new permission: the save goes through `versioned_write` and the page's own gates
  (401 and 403 as today). Query text never goes into a log or a message of the server.

## 7. Acceptance tests

1. Each rule of section 5 for each target, and the owner's shape of text (header, two blocks, `AND` alone on a line, notes).
2. Property: no term of the input is missing from the output, as a term or inside a mark; converting twice is equal.
3. Chips: by type, "Add all", no duplicate for another spelling, hidden when complete and for a reader.
4. Each row of the table in section 4, both dialogs' answers, and "Keep this text".
   Typing, clearing, "Remove", the bulk conversion and its toasts, a PubMed spelling in the map, the AI mark, a refused bound.
5. Save, reload, a save of another field that leaves the stored map byte for byte, clash and change views by database, restore, version list, MCP write and read; an old API shows no tabs and sends nothing.
   The page's 401 and 403 tests cover this field by the same route; an error holds no query text.
6. Bounds of section 3 and unknown keys refused on the server and told on the page; a malformed stored entry does not break the read.
7. Word and PROSPERO with none, one and two queries; amendment row prints by database.
8. E2E on the real stack: add all, convert, edit, save, reload, change PubMed, see it out of date.
