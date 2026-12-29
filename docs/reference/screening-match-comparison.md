---
status: draft
last_reviewed: 2026-12-29
owner: '@raphaelfh'
---

# Comparison of the two match rules

Made by `backend/scripts/screening_match_eval` on 2026-12-29, before the AI match was released.
Everything below this paragraph is the report as the tool wrote it. It was the only complete run: a
second one, at medium effort, had read 137 records of the trial review when this one ended. By the
rule fixed before both (step 5 of the tool's README) it could no longer change the choice.

- provider: anthropic
- model: claude-sonnet-5-6
- effort: low
- prompt version: d1aded69b330
- left out before the sample: 2294 without an abstract, 35 with an abstract under 100 characters, 44 others with the trial registration number of a kept record; 466 copies (same title and year) read as one with another. They are in no figure
- sources: Cochrane set, Mendeley Data doi.org/10.17632/7sgmg89zb6.1 (CC BY 4.0); SYNERGY 1.0, doi.org/10.34894/HE6NAQ (CC0)
- kept means: included in the review
- note: CD013071 (Testosterone replacement in men with sexual dysfunction) was left out: its published text excludes men with primary or secondary hypogonadism, and most of its own included studies name hypogonadism (31 of 48 kept records name what its published text excludes).
- records that could not be read: 0

**The rule: no clear reason to change.** The overall rating stays, and nothing changes in the code. This is no proof that it is the better one.

Average precision: overall rating 0.687, mean of the criteria 0.306, difference -0.381. The mean did better in 0 of 6 reviews. A reason to change needs at least +0.03 and 5 reviews.

- Kept records with a match under 30: 3 of 161, 1.9% (limit 10%; one-sided 95% upper limit 4.7%). Fine, for studies that were included in the end.
  - CD013042, Manual therapy and exercise for lateral elbow pain: 1 of 24, 4.2% (upper limit 18.3%)
  - CD013591, Mobile health (m‐health) smartphone interventions for adolescents and adults with overweight or obesity: 0 of 18, 0.0% (upper limit 15.3%)
  - CD012268, Calcium supplementation for people with overweight or obesity: 0 of 18, 0.0% (upper limit 15.3%)
  - CD013880, Models for delivery and co‐ordination of primary or secondary health care (or both) to older adults living in aged care facilities: 0 of 43, 0.0% (upper limit 6.7%)
  - CD015432, Ibuprofen for acute postoperative pain in children: 2 of 42, 4.8% (upper limit 14.2%)
  - CD013199, Halo sign on temporal artery ultrasound versus temporal artery biopsy for giant cell arteritis: 0 of 16, 0.0% (upper limit 17.1%)
- Kept records suggested Exclude: 2 of 161, 1.2% (limit 5%; one-sided 95% upper limit 3.9%). Fine, for studies that were included in the end.
  - CD013042, Manual therapy and exercise for lateral elbow pain: 1 of 24, 4.2% (upper limit 18.3%)
  - CD013591, Mobile health (m‐health) smartphone interventions for adolescents and adults with overweight or obesity: 0 of 18, 0.0% (upper limit 15.3%)
  - CD012268, Calcium supplementation for people with overweight or obesity: 0 of 18, 0.0% (upper limit 15.3%)
  - CD013880, Models for delivery and co‐ordination of primary or secondary health care (or both) to older adults living in aged care facilities: 0 of 43, 0.0% (upper limit 6.7%)
  - CD015432, Ibuprofen for acute postoperative pain in children: 1 of 42, 2.4% (upper limit 10.8%)
  - CD013199, Halo sign on temporal artery ultrasound versus temporal artery biopsy for giant cell arteritis: 0 of 16, 0.0% (upper limit 17.1%)

## The reviews that decide

Kept means included in the review. A record that was kept at title and abstract and fell at full text counts among the others, so the two figures say nothing about those.

| Review | Match is | Read (kept) | Not read (kept) | Average precision | Left unread at 95% of kept | Kept with a match under 30 | Kept suggested Exclude | AI is unsure | Findings that lost their quote | Kept above the line after 10 (used) | Kept above the line after 30 (used) | Kept above the line after 60 (used) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **All** | Overall rating | 1061 (161) | 0 (0) | 0.687 | 95.2% | 1.9% | 1.2% | 19.2% | 0.3% | 95.8% (10) | 98.0% (16) | 97.7% (16) |
| **All** | Mean of the criteria | 1061 (161) | 0 (0) | 0.306 | 89.3% | 0.0% | 0.0% | 46.1% | 0.3% | 98.2% (10) | 98.9% (16) | 98.5% (16) |
| CD013042 | Overall rating | 174 (24) | 0 (0) | 0.590 | 89.7% | 4.2% | 4.2% | 18.3% | 0.3% | 95.7% (10) | 95.8% (24) | 95.8% (24) |
| CD013042 | Mean of the criteria | 174 (24) | 0 (0) | 0.457 | 72.8% | 0.0% | 0.0% | 54.1% | 0.3% | 95.4% (10) | 95.8% (24) | 95.8% (24) |
| CD013591 | Overall rating | 168 (18) | 0 (0) | 0.767 | 95.2% | 0.0% | 0.0% | 35.3% | 0.5% | 97.4% (10) | 100.0% (18) | 100.0% (18) |
| CD013591 | Mean of the criteria | 168 (18) | 0 (0) | 0.061 | 89.8% | 0.0% | 0.0% | 63.2% | 0.5% | 99.1% (10) | 100.0% (18) | 100.0% (18) |
| CD012268 | Overall rating | 168 (18) | 0 (0) | 0.966 | 98.9% | 0.0% | 0.0% | 7.4% | 0.0% | 96.5% (10) | 100.0% (18) | 100.0% (18) |
| CD012268 | Mean of the criteria | 168 (18) | 0 (0) | 0.656 | 97.6% | 0.0% | 0.0% | 10.7% | 0.0% | 98.1% (10) | 100.0% (18) | 100.0% (18) |
| CD013880 | Overall rating | 193 (43) | 0 (0) | 0.782 | 99.0% | 0.0% | 0.0% | 10.7% | 0.4% | 93.1% (10) | 96.2% (30) | 95.3% (43) |
| CD013880 | Mean of the criteria | 193 (43) | 0 (0) | 0.229 | 97.0% | 0.0% | 0.0% | 47.8% | 0.4% | 99.3% (10) | 100.0% (30) | 100.0% (43) |
| CD015432 | Overall rating | 192 (42) | 0 (0) | 0.353 | 90.7% | 4.8% | 2.4% | 10.9% | 0.3% | 93.8% (10) | 96.1% (30) | 95.2% (42) |
| CD015432 | Mean of the criteria | 192 (42) | 0 (0) | 0.254 | 87.4% | 0.0% | 0.0% | 38.9% | 0.3% | 97.4% (10) | 97.5% (30) | 95.2% (42) |
| CD013199 | Overall rating | 166 (16) | 0 (0) | 0.665 | 97.7% | 0.0% | 0.0% | 16.5% | 0.2% | 98.4% (10) | 100.0% (16) | 100.0% (16) |
| CD013199 | Mean of the criteria | 166 (16) | 0 (0) | 0.179 | 91.1% | 0.0% | 0.0% | 23.8% | 0.2% | 99.9% (10) | 100.0% (16) | 100.0% (16) |

## Others that stand above the median kept record

For a person to judge: the published label may be wrong, or the record may fit and have fallen for a reason its abstract does not show. The titles stand in `others-to-judge.md`, which is not shared. The labels stay as they are.

- CD013042, Manual therapy and exercise for lateral elbow pain, above 86: CD013042:e3d794cdf79a
- CD013591, Mobile health (m‐health) smartphone interventions for adolescents and adults with overweight or obesity, above 81: none
- CD012268, Calcium supplementation for people with overweight or obesity, above 86: none
- CD013880, Models for delivery and co‐ordination of primary or secondary health care (or both) to older adults living in aged care facilities, above 93: none
- CD015432, Ibuprofen for acute postoperative pain in children, above 93: CD015432:900466ec553a, CD015432:b506852b8840
- CD013199, Halo sign on temporal artery ultrasound versus temporal artery biopsy for giant cell arteritis, above 82: none

## Reported only (SYNERGY)

Kept means included in the review. These decide nothing.

| Review | Match is | Read (kept) | Not read (kept) | Average precision | Left unread at 95% of kept | Kept with a match under 30 | Kept suggested Exclude | AI is unsure | Findings that lost their quote | Kept above the line after 10 (used) | Kept above the line after 30 (used) | Kept above the line after 60 (used) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Appenzeller-Herzog_2019 | Overall rating | 175 (25) | 0 (0) | 0.681 | 90.3% | 4.0% | 0.0% | 47.2% | 0.6% | 95.1% (10) | 96.0% (25) | 96.0% (25) |
| Appenzeller-Herzog_2019 | Mean of the criteria | 175 (25) | 0 (0) | 0.163 | 69.9% | 0.0% | 0.0% | 80.8% | 0.6% | 97.1% (10) | 100.0% (25) | 100.0% (25) |
| van_Dis_2020 | Overall rating | 200 (50) | 0 (0) | 0.925 | 90.6% | 8.0% | 4.0% | 16.0% | 0.1% | 92.5% (10) | 95.8% (30) | 96.0% (50) |
| van_Dis_2020 | Mean of the criteria | 200 (50) | 0 (0) | 0.517 | 78.7% | 0.0% | 0.0% | 54.4% | 0.1% | 94.0% (10) | 97.3% (30) | 98.0% (50) |

## The review for trying the prompt

It never counts.

| Review | Match is | Read (kept) | Not read (kept) | Average precision | Left unread at 95% of kept | Kept with a match under 30 | Kept suggested Exclude | AI is unsure | Findings that lost their quote | Kept above the line after 10 (used) | Kept above the line after 30 (used) | Kept above the line after 60 (used) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| CD013059 | Overall rating | 166 (16) | 0 (0) | 0.790 | 86.4% | 6.2% | 12.5% | 4.9% | 1.2% | 97.1% (10) | 100.0% (16) | 100.0% (16) |
| CD013059 | Mean of the criteria | 166 (16) | 0 (0) | 0.107 | 0.0% | 12.5% | 12.5% | 4.9% | 1.2% | 98.8% (10) | 100.0% (16) | 100.0% (16) |

## The same record read twice

100 records.

- Overall rating: 1.0 points apart on average, 2 more than 10 apart, 6 with another side.
- Mean of the criteria: 2.6 points apart on average, 11 more than 10 apart, 5 with another side.

## The criteria

They were typed by hand from the published text of each review, by rules fixed before any record was read by a model; `manifest.py` holds them and the rules. Whoever fixed the rules knew reports on the kept records of the reviews drawn first. What is not as published:

- CD013059: The short name LTC is written out.
- CD013042: Line 4 joins two published sentences, 'Primary comparators were' and 'We also included comparisons': they are alternatives.
- CD013042: The end of line 4 was 'with or without glucocorticoid injection', which can be read as an injection in one arm only. The results in the published abstract count four trials that added manual therapy or exercises to an injection.
- CD013042: Line 5 says 'only' twice: by the methods section a trial with more groups counts through its relevant ones.
- CD012268: Line 4 says that one comparison is enough, and that another treatment must be the same in both arms: so the methods section.
- CD012268: Line 5 was 'We excluded studies that evaluated the effect of calcium and vitamin D or mixed minerals compared to placebo'. The review used the calcium arm of trials that also had a combined arm. Its methods section shows this by what it did with such trials, not by a stated rule.
- CD013880: The published lines 5 and 6, 'Primary outcomes were' and 'Secondary outcomes included', are gone: they only name what the review measured.
- CD013880: The short name ACF is written out.
- CD015432: Line 2 joins the comparisons of the two published sentences, 'that compared ibuprofen to placebo or any active comparator' and 'We included RCTs that compared different administration routes, doses of ibuprofen and schedules': they are alternatives. What the first sentence asks of every trial stands in line 1.
- CD015432: The last words of line 2, on other drugs, are from the methods section.
- CD013199: Line 1 joins three published sentences: the second allows polymyalgia rheumatica, the fourth allows a comparison with biopsy. The short names are written out.
- CD013199: The sentences 'Although we have chosen to use this classification' and 'This increases the specificity of TAB', and the reasons given in the last one, are gone: they comment on the method.

## How to read this

- **Average precision**: how well the kept records stand above the others when the list is sorted by match. 1 is perfect. It decides the rule. One other record stands for many, so a few of them ranked high can lower it a lot.
- **Left unread at 95% of kept**: reading from the highest match down until 95% of the kept records are found, the share of the list that need not be read.
- **Kept above the line**: the line is the match that about 95% of the kept records found so far reach. The figure is the share of all kept records at or above it.
- **AI is unsure**: the share of all records shown on neither side.
- **Findings that lost their quote**: the AI gave a quote that is not in the text, so the finding counts as unclear.
- Every share counts each record for as many as it stands for in its review.
- In **All**, average precision, records left unread and the line are means over the reviews. The other figures pool the records.
- The line is made from records drawn at random, 200 times. The number used stands in brackets: a sample holds 50 kept records at most.
- The upper limits are exact (Clopper-Pearson) and take the records as independent. They come from few reviews, and some studies have several records: the doubt is larger.
- Labels come from published lists, so they are approximate. This claims no accuracy.
