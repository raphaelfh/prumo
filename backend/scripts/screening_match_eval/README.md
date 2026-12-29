# The comparison of the two match rules: what to do

You run this once, on your own key, before the AI match goes live. It reads up to 1,800
records of public reviews, 100 of them twice, and says which of two ways to form the match is
better, and whether two figures are too high to go on.

You need: a Mac, about 3 GB of free disk, a key of the AI provider you mean to screen with, and
some hours in which the Mac stays awake. You can stop and go on at any time.

Nothing is sent to an AI in steps 1 to 4. No step touches prumo's data.

## 1. Download two sets

Make a folder `prumo-comparison` in your home folder. In it make two folders, `cochrane` and
`synergy`. Check the licence on each page before you download.

| Page | What to download | Where to put it |
|---|---|---|
| <https://data.mendeley.com/datasets/7sgmg89zb6/1> (CC BY 4.0) | `20240827_Systematic_review_manual_search_data.zip` (106 MB) | unzip it (double click) inside `cochrane` |
| <https://doi.org/10.34894/HE6NAQ>, version 1.0 (CC0) | Access Dataset, then the whole dataset as ZIP | unzip it inside `synergy` |

Leave the many small `works_1.zip` files inside SYNERGY as they are.

## 2. Open the Terminal in the right place

Open the app Terminal. Type `cd `, with a space after it, drag the folder `backend` of this
branch onto the window, and press Enter. Then paste this and press Enter:

```bash
uv sync --frozen --extra dev
```

Stay in this window until the end. If it says `command not found: uv`, that program is missing:
ask whoever helps you with prumo to install it.

## 3. Prepare the records (no AI, no key)

```bash
PYTHONPATH=scripts uv run python -m screening_match_eval.prepare
```

- It ends with `Ready`. Above that stand the nine reviews and their criteria. Read them.
- All criteria were typed by hand, by the rules at the top of `manifest.py`. A line `Changed:` says
  what is different from the published text, and why. If one is wrong, say so now: after the first
  run they may not change.
- For Appenzeller-Herzog, open the link and compare the criteria with the method section of the
  paper: only its abstract could be read. The other one, van Dis, was read in its method section.
- `was left out` names a review whose published criteria contradict most of its own included
  studies, and the next one in the drawn order took its place. The same check is shown for each
  review that is used.
- `Left out before the sample` counts what no figure holds: records without an abstract or with one
  under 100 characters, and others that are a further report of a trial that was kept, known by its
  registration number. Copies with the same title and year are read as one record.
- At the top stand the labels of the Cochrane files, how they were read, and what kept means. The
  simulated searches only say whether the review included a record (`True`) or not (`False`), so
  there kept means included in the review: what was kept at title and abstract and fell at full text
  counts among the others. A label marked `not understood` was left out, with its records. If a line
  looks wrong to you, stop and ask: every figure rests on it.
- If it names a file, a sheet or a line and says what is wrong there, do what it says in a copy, put
  the copy in place of the file, and run step 3 again. Keep the first file outside `cochrane`.
- If it says `Only ... usable Cochrane reviews were found`, nothing is broken: the tool may not know
  a column. If the text names something to do, such as a zip file that is not unzipped, do that first. Else send the whole text to whoever
  helps you with prumo. If it says that the reviews `have no selection criteria`, first download the
  other file of that page too (`20240827_Systematic_Review_Data.zip`, 467 MB), unzip it inside
  `cochrane`, and run step 3 again.

## 4. See the cost (no AI, no key)

```bash
PYTHONPATH=scripts uv run python -m screening_match_eval.runner --provider openai --model gpt-5.6-luna --dry-run
```

It shows the number of calls, the tokens and, for the models below, the price in US$. It ends with
`Nothing was sent`. Use the model you mean to screen with:

| Model | Write | Expected for everything |
|---|---|---|
| GPT-5.6 Luna | `--provider openai --model gpt-5.6-luna` | about US$ 2 |
| Claude Haiku 4.5 | `--provider anthropic --model claude-haiku-4-5` | about US$ 8 |
| Claude Sonnet 5.6, low effort | `--provider anthropic --model claude-sonnet-5-6` | about US$ 16, more with its thinking |
| GPT-5.6 Terra | `--provider openai --model gpt-5.6-terra` | about US$ 18 |

Prices were noted on 2026-12-27. Look at your provider's page today. A model that thinks first can
cost several times more; step 5 shows the real figure after 20 records.

## 5. Run it (this costs money)

First set a spending limit on your provider's page. Then paste this line, press Enter, paste your
key and press Enter again. The key does not show while you paste it, and it is not stored:

```bash
read -s "SCREENING_MATCH_EVAL_API_KEY?Paste your key: " && export SCREENING_MATCH_EVAL_API_KEY
```

Then, with the same model as in step 4:

```bash
PYTHONPATH=scripts uv run python -m screening_match_eval.runner --provider openai --model gpt-5.6-luna --budget-tokens 8000000
```

It stops and asks three times. Type `yes` and Enter to go on; anything else stops it.

1. **Before anything is sent**, with the calls, the tokens, the price, and the most this start can
   cost.
2. **After 20 records**, with what they really cost and what the rest will cost.
3. **After the trial review**, with its figures. That review never counts: it is the last moment to
   say that the prompt must change. After this `yes` it may not change for these reviews.

`--budget-tokens` is a hard limit for one start; each new start has its own. The run stops by itself
before a record that could pass it. A request that failed without saying what it cost counts as the
most it can cost. At the prices of step 4, 8,000,000 tokens are never more than US$ 9.60 with Luna,
US$ 40 with Haiku, US$ 80 with Sonnet and US$ 96 with Terra; what you should expect is in the table.
A record is only sent while the most it can take is still free, 70,000 to 100,000 tokens, so a
smaller limit sends nothing.

### Sonnet at medium effort

The app asks Claude at low effort. To see what that loses, run the same line once more with
`--effort medium` at its end, after the first run is done. It reads the same records, is paid
apart, and keeps its replies and its report in `~/prumo-comparison/report-medium`. Medium thinks
more, so it costs more than the table says and may reach the limit of one start: the same line goes
on. It asks two questions, not three, because the trial review was judged in the first run.

Fixed on 2026-12-28, before any run. Compare the two STOP figures of the two reports, both under
the overall rating, over the kept records of the deciding reviews. The app stays at low, unless one
of these is true.

- Low ends in a STOP and medium does not.
- Low has at least five more kept records suggested Exclude than medium, as the reports count them,
  and medium does not end in a STOP.

If both end in a STOP, neither is used as it is. The way the match is formed is read from the run
at the effort that stays. If a kept record could not be read, start that run again first. If one
still cannot, or a report chose the mean, the count is made from both `replies.jsonl` and
`reviews.json`, over the records both runs read, under the overall rating.

This is a cautious choice, not proof that medium is better: near a limit one record can turn it.
Read the difference beside what the report says of the records read twice.

If medium stays, `EFFORT` in `prompts/screening_match.py` changes, and with it the prompt version:
say in the pull request that the report was made at medium under the version it names.

## 6. Stop and go on

- To stop: press Control and C together.
- To go on: run the command of step 5 again, the same one. In a new Terminal window do step 2 and
  the key line first. Records already read are not read or paid again; only the one that was being
  read when you stopped may be.
- Use one window at a time. A second one is refused.
- `The provider refused the call`: check the key, the credit and the model on its page. With 429 it
  has already waited twice: wait some minutes more. Then start the same command again.

## 7. The result

It ends with `Done` and the place of `report.md`. Open that file. At the top stand:

- whether there is a reason to change the way the match is formed, by the rule fixed before the
  run. It says "no clear reason to change" or "a reason to change". Neither is a proof: six reviews
  are few. The line below gives the numbers behind it, so you see a near miss. The words are
  explained at the end of the report, under "How to read this";
- the two figures with their limits, and under each the figure of every review that decides, so you
  see when one review alone causes it. If one says **STOP**, do not merge: talk about it first.
  "Fine" speaks only of studies that were included in the end, not of all that a person would keep
  at title and abstract.

Beside each figure stands how many records it rests on and the exact upper limit: with so few
records the true share may be as high as that (one-sided, 95%). As the records come from few
reviews, the real doubt is larger.

If it says that some records could not be read, run the command once more to try those again. They
stand in no figure, and neither does what was left out in step 3.

The report also names, by number only, the other records that stand above the median kept record.
Their titles are in `others-to-judge.md` beside it: read them, as some may fit the review after all.
This changes no figure.

Send `report.md` back. It holds figures and names of reviews, no text of a record, and goes to
`docs/reference/screening-match-comparison.md`. Do not share the folders `cochrane`, `synergy`,
`data` or the files `replies.jsonl` and `others-to-judge.md`. When all is done, close the Terminal
window: the key is gone with it.

## For a developer

- `manifest.py` sizes, prices, the typed criteria and the check of a review; `tables.py` opens a
  file and `prepare.py` makes the reviews of it; `runner.py` the calls; `scoring.py` the figures and
  the report. Tests: `tests/unit/test_screening_match_eval.py` and
  `test_screening_match_eval_files.py`.
- The commands use the folders of step 1. Others: `--cochrane`, `--synergy` and `--out` of
  `prepare`, `--data` and `--out` of `runner`.
- Both halves were prepared from the real files on 2026-12-28. The Cochrane files are of 2024-08-27:
  22 reviews, 18 of them usable. An unknown column of another table is one more name in `NAMES` of
  `prepare.py`.
- The usable reviews are taken in one seeded order (`seeded_order`). A chosen one without typed
  criteria in `COCHRANE` stops `prepare`: criteria are never made from the published paragraph.
- The run uses the prompt, checks and match functions of the app, opens no database, reads no
  `.env`, and refuses to run in CI.
