# ClinicalTrials.gov API v2 answers

`GET https://clinicaltrials.gov/api/v2/...`, recorded 2026-12-26 with public terms, trimmed to the
fields the client reads. No test reaches the service.

| File | Request |
|---|---|
| `version.json` | `/version` |
| `page1.json` | `/studies?query.term="cystic fibrosis" AND ivacaftor&countTotal=true&pageSize=5&fields=NCTId` (221 studies, 5 ids, a token) |
| `record.json` | `/studies?query.term=NCT00000102&countTotal=true&pageSize=1&fields=NCTId,BriefTitle,...` (a total of 1, with a token) |
| `unknown.json` | `/studies?query.term=zzqxvbnm&countTotal=true&pageSize=1&fields=NCTId` (zero) |
| `or_unknown.json` | `/studies?query.term=(asthma OR zzqxvbnm)&countTotal=true&pageSize=1&fields=NCTId` |
| `phrase_heart.json` | `/studies?query.term="heart attack"&countTotal=true&pageSize=1&fields=NCTId` |
| `ids.json` | `/studies?filter.ids=NCT00000102,NCT04280705,NCT99999999&fields=NCTId,BriefTitle,OfficialTitle,BriefSummary,StudyFirstPostDate&countTotal=true&pageSize=1000` (2 returned; one without an official title) |
| `unbalanced.txt` | `/studies?query.term=("asthma" OR stroke&...` (400, plain text) |
| `badtoken.txt` | `/studies?query.term=asthma&pageToken=xx&...` (400, plain text) |

## Built by hand, never recorded

The service was not seen answering any of these; their shape is assumed.

- `no_title.json`: a study with no title at all.
- `month_date.json`: a first-posted date with only month and year.
- `new_number.json`: an old number (`NCT00000003`) answered under a new one.
- Written inside the tests: 429, 5xx, a `Retry-After` header, a redirect, a body above the cap, a
  body that drips, a connection closed with no answer, a last page after several full ones, a
  changed `/version`, a `/version` prumo could not keep, a date that is none, U+0000 in a text, a
  study that cannot be read, curly and other double quotes.
