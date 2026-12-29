"""Turns the two downloads into ``reviews.json``: nine reviews, sampled. No model, no key.

The simulated searches of the Cochrane set hold one file for each review, with several facts in
one cell behind marks such as ``[TIT]``; see ``_unmarked``. Other tables (csv, tsv, xlsx) and
json (``tables.py``) are read by the usual names of a column, and it stops with the names it found
when it cannot tell. It never guesses a label.
"""

from __future__ import annotations

if __name__ == "__main__":
    from screening_match_eval import without_env

    without_env()

import argparse
import csv
import hashlib
import json
import random
import re
import sys
import unicodedata
import zipfile
import zlib
from collections import Counter, defaultdict
from collections.abc import Iterator, Mapping, Sequence
from pathlib import Path
from typing import Any, Literal, NamedTuple, TypeVar

from app.schemas.screening_match import MatchCriterion, MatchRecord
from screening_match_eval.manifest import (
    COCHRANE,
    COCHRANE_REVIEWS,
    HOME,
    KEPT_PER_REVIEW,
    MOST_NAMING_EXCLUDED,
    OTHERS_PER_REVIEW,
    SEED,
    SYNERGY,
    EvalRecord,
    EvalReview,
    EvalSet,
    KeptMeans,
    Role,
    SynergyReview,
    left_out_words,
    outside_the_code,
    save_set,
)
from screening_match_eval.tables import (
    KINDS,
    Part,
    UnreadableError,
    columns,
    is_blank,
    plain_name,
    read,
)

#: A review with fewer cannot say anything about ranking.
MIN_KEPT = 10
MIN_OTHERS = 50
#: A shorter one is a stub, such as "This corrects the article".
MIN_ABSTRACT = 100

#: The numbers under which registries hold a trial. A dash comes in several forms.
_DASH = "[-\u2010\u2011\u2013]"
_TRIAL_NUMBERS = re.compile(
    r"(?<![A-Z0-9])(?:"
    r"NCT\W{0,3}\d{8}|ISRCTN\W{0,3}\d{8}|ACTRN\W{0,3}\d{14}|DRKS\W{0,3}\d{8}|NTR\W{0,3}\d{3,4}"
    r"|UMIN\W{0,3}\d{9}|KCT\W{0,3}\d{7}|PACTR\W{0,3}\d{15,16}|TCTR\W{0,3}\d{11}|jRCT\w?\d{9,10}"
    r"|IRCT\W{0,3}\d{8,}(?:N\d+)?|CTRI/\d{4}/\d{2,3}/\d{6}"
    rf"|[Cc][Hh][Ii]CTR(?:{_DASH}?[A-Z]+{_DASH}?)?\d{{8,10}}|RBR{_DASH}\w{{6,7}}"
    rf"|\d{{4}}{_DASH}\d{{6}}{_DASH}\d{{2}}"  # EudraCT
    r")(?!\d)"
)

#: What each fact may be called in the Cochrane files. If a download uses another name, add
#: it here: nothing else has to change.
NAMES: dict[str, tuple[str, ...]] = {
    "review": ("review_id", "cochrane_id", "cd_number", "cd_id", "review_doi", "review"),
    "review_title": ("review_title", "sr_title"),
    "title": ("title", "study_title", "article_title"),
    "abstract": ("abstract", "study_abstract", "article_abstract"),
    "label": (
        "label",
        "screening_outcome",
        "outcome",
        "decision",
        "status",
        "category",
        "included",
    ),
    "criteria": ("selection_criteria", "criteria", "eligibility_criteria", "inclusion_criteria"),
    "exclusion": ("exclusion_criteria",),
    "question": ("objectives", "objective", "research_question", "question"),
    "year": ("publication_year", "year"),
    "language": ("language",),
    "type": ("publication_type", "article_type"),
    # Read for a trial's number only: a registry's own record holds it there. Never stored.
    "author": ("author", "authors"),
}
_KNOWN = frozenset(name for names in NAMES.values() for name in names)
#: Facts of which a row can hold one only. Of the others the first name wins.
_ONE_ONLY = ("title", "abstract")
#: What stands in an empty cell when a program filled it.
_GAPS = frozenset(
    ("na", "n_a", "nan", "none", "null", "not_available", "no_abstract", "no_abstract_available")
    + ("abstract_not_available", "no_abstract_text_available")
)
_SPREADSHEET_ERRORS = ("#NAME?", "#VALUE!", "#REF!", "#N/A", "#NULL!", "#NUM!", "#DIV/0!")
_FILES_ABOUT_NOTHING = {"metadata", "meta", "review", "reviews", "studies", "data", "info"}

#: The marks inside the two cells of a simulated search, and the fact behind each.
_MARKS = {
    "RTI": "review_title",
    "BG": "background",
    "OBJ": "objective",
    "SEL": "selection_criteria",
    "TIT": "title",
    "ABS": "abstract",
}
_MARKED = {"review_data": "[RTI]", "title_abstract": "[TIT]"}  # the columns, and how they begin
_SIMULATED_FILE = "_data_cleaned"  # the end of each file's name

T = TypeVar("T")
Step = Literal["included", "full_text", "title_abstract", "excluded", "not_included"]


def step_of(value: object) -> Step | None:
    """The step a label names. ``excluded`` alone does not say which, and stays so."""
    try:
        number = float(str(value).strip().replace(",", "."))
    except ValueError:
        pass
    else:
        steps: dict[float, Step] = {1.0: "included", 0.5: "full_text", 0.0: "title_abstract"}
        return steps.get(number)
    text = plain_name(value)
    if str(value).strip().endswith("?"):
        return None
    if text in ("true", "yes"):
        return "included"
    if text in ("false", "no"):
        return "title_abstract"
    if text.startswith("includ"):
        return "included"
    if text.startswith("exclu"):
        full, first = "full" in text, "title" in text or "abstract" in text
        if full != first:
            return "full_text" if full else "title_abstract"
        return "excluded" if text in ("excluded", "excluded_studies") else None
    return "title_abstract" if text.startswith("additional") else None


def _names_a_step(text: str) -> bool:
    """Of a file, a sheet or a key. A number there counts files, it is no label."""
    return any(letter.isalpha() for letter in text) and step_of(text) is not None


class Study(NamedTuple):
    sent: MatchRecord
    step: Step
    numbers: frozenset[str]  # under which registries hold its trial


class _Found:
    """One Cochrane review while its parts are being collected."""

    def __init__(self) -> None:
        self.title = ""
        self.question: str | None = None
        self.criteria_texts: set[str] = set()
        self.studies: list[Study] = []
        self.labels: Counter[tuple[str, Step | None]] = Counter()  # as written, and as read
        self.only_included = False  # the labels say no more than "in the review" or not


# --- reading the Cochrane files -----------------------------------------------------------


def _is_gap(value: object) -> bool:
    if is_blank(value) or value != value:  # not a number, as json and spreadsheets write it
        return True
    return isinstance(value, str) and (
        value.strip() in _SPREADSHEET_ERRORS or (len(value) < 40 and plain_name(value) in _GAPS)
    )


def _unmarked(row: Mapping[str, Any]) -> dict[str, Any] | None:
    """A row of a simulated search with a cell for each fact; None for any other row."""
    cells = {plain_name(key): value for key, value in row.items()}
    if not _MARKED.keys() <= cells.keys():
        return None
    facts = {key: value for key, value in cells.items() if key not in _MARKED}
    for column, start in _MARKED.items():
        text = str(cells[column] or "").strip()
        if not text.startswith(start):
            raise UnreadableError(
                f"a cell of {column} does not begin with {start}. Send this text to whoever helps "
                "you with prumo."
            )
        parts = re.split(rf"\[({'|'.join(_MARKS)})\]", text)
        for mark, part in zip(parts[1::2], parts[2::2], strict=True):
            fact = _MARKS[mark]
            # A mark that comes again is part of the text it stands in.
            facts[fact] = f"{facts[fact]}[{mark}]{part}" if fact in facts else part
    return {key: v.strip() if isinstance(v, str) else v for key, v in facts.items()}


def _facts(row: Mapping[str, Any]) -> dict[str, Any]:
    """What ``row`` holds, under the names of ``NAMES``; empty values left out."""
    given = {plain_name(key): (str(key), value) for key, value in row.items() if not _is_gap(value)}
    facts: dict[str, Any] = {}
    for fact, names in NAMES.items():
        held = [given[name] for name in names if name in given]
        if not held:
            continue
        facts[fact] = held[0][1]
        if fact in _ONE_ONLY and any(value != held[0][1] for _, value in held):
            raise UnreadableError(_which(fact, [key for key, _ in held]))
        if fact == "label":
            understood = [(key, value) for key, value in held if step_of(value) is not None]
            if len({step_of(value) for _, value in understood}) > 1:
                raise UnreadableError(_which(fact, [key for key, _ in understood]))
            facts[fact] = (understood or held)[0][1]
    return facts


def _which(fact: str, keys: Sequence[str]) -> str:
    return (
        f"the columns {' and '.join(keys)} could each be the {fact} and do not say the same. "
        "Give the wrong one another name in a copy of the file, or send this text to whoever "
        "helps you with prumo."
    )


def _review_name(value: object) -> str:
    """A spreadsheet makes 4501 of what a table calls 4501.0."""
    return re.sub(r"^(\d+)\.0+$", r"\1", str(value).strip())


def _collect(node: Any, review: str, label: object, into: dict[str, _Found]) -> None:
    """Walk rows and nested json. ``review`` and ``label`` come from the file or the key above."""
    if isinstance(node, list):
        for item in node:
            _collect(item, review, label, into)
        return
    if not isinstance(node, Mapping):
        return
    marked = _unmarked(node)
    facts = _facts(marked or node)
    review = _review_name(facts["review"]) if "review" in facts else review
    label = facts.get("label", label)
    own = step_of(label)
    if marked and own == "title_abstract":  # "False" there: at which step it fell is not said
        own = "not_included"
    if "abstract" in facts or ("title" in facts and ("label" in facts or "criteria" not in facts)):
        if own is not None:
            sent = _record(facts)
            numbers = trial_numbers(sent.title, sent.abstract, facts.get("author"))
            into[review].studies.append(Study(sent, own, numbers))
        if own is not None or "label" in facts:
            into[review].labels[str(label), own] += 1
        into[review].only_included |= marked is not None
    if "criteria" in facts:
        found = into[review]
        first = not found.criteria_texts
        found.criteria_texts.add(str([facts["criteria"], facts.get("exclusion")]))
        if first:
            found.question = str(facts["question"]).strip() if "question" in facts else None
            title = facts.get("review_title") or (facts.get("title") if own is None else None)
            found.title = str(title or review)
    for key, value in node.items():
        if isinstance(value, list | dict):
            named = _names_a_step(str(key))
            inner = str(key) if isinstance(value, dict) and not named else review
            _collect(value, inner, key if named else label, into)


def _text(value: Any) -> str:
    """A text as it may be sent. Half of a two-part letter, which json can hold, is replaced."""
    if isinstance(value, list) and all(isinstance(part, str) for part in value):
        value = " ".join(value)
    if isinstance(value, list | dict):
        raise UnreadableError(
            "a title or an abstract is no plain text there. Send this text to whoever helps you "
            "with prumo."
        )
    return str(value).encode("utf-16", "surrogatepass").decode("utf-16", "replace").strip()


def _year(value: object) -> int | None:
    found = re.search(r"\b(1[89]|20)\d\d\b", str(value or ""))
    return int(found.group()) if found else None


def _record(facts: Mapping[str, Any]) -> MatchRecord:
    return MatchRecord(
        title=_text(facts.get("title", "")),
        abstract=_text(facts.get("abstract", "")),
        publication_year=_year(facts.get("year")),
        language=str(facts["language"]) if "language" in facts else None,
        article_type=str(facts["type"]) if "type" in facts else None,
    )


def _typed(lines: Sequence[tuple[Any, str]]) -> list[MatchCriterion]:
    return [
        MatchCriterion(id=f"c{n}", kind=kind, text=text)
        for n, (kind, text) in enumerate(lines, start=1)
    ]


def _named_by_file(path: Path) -> tuple[str, str | None]:
    """A file for one review names it; ``CD01/included.csv`` names the step, its folder the review."""
    if _names_a_step(path.stem):
        return path.parent.name, path.stem
    if plain_name(path.stem) in _FILES_ABOUT_NOTHING:
        return path.parent.name, None
    return path.stem.removesuffix(_SIMULATED_FILE), None


def _studies_without_review(part: Part) -> bool:
    """Whether the records of this table do not say of which review they are.

    A name merged over many lines is held by the first one only: the others would be counted
    to another review.
    """
    if part.lines is None:
        return False
    lacking, named = 0, False
    for row, line in zip(part.rows, part.lines, strict=True):
        facts = _facts(row)
        if "review" in facts:
            named = True
        elif not lacking and ("abstract" in facts or "title" in facts):
            lacking = line
        if named and lacking:
            raise UnreadableError(
                f"{part.place}, line {lacking}: the record names no review, and other lines do. "
                "If the name is merged over several lines, undo that in a copy of the file and "
                "fill the name in on each line."
            )
    return bool(lacking)


def _collect_file(path: Path, into: dict[str, _Found], notes: list[str]) -> list[str]:
    """Read one file into ``into``; gives the columns of each of its parts."""
    parts = read(path, _KNOWN, notes)
    review, label = _named_by_file(path)
    steps = {part.sheet for part in parts if part.sheet and _names_a_step(part.sheet)}
    nameless = {p.sheet for p in parts if _studies_without_review(p) and p.sheet not in steps}
    for part in parts:
        # Several sheets with records and no name of a review: each sheet is one.
        own = str(part.sheet) if len(nameless) > 1 and part.sheet in nameless else review
        try:
            _collect(part.rows, own, part.sheet if part.sheet in steps else label, into)
        except UnreadableError as reason:
            raise UnreadableError(f"{part.place}: {reason}") from None
    return [columns(part) for part in parts]


def _what_to_do(folder: Path, files: Sequence[Path], readable: Sequence[Path]) -> str:
    """The step the person left out, when the files show one."""
    if not files:
        return f"There are no files in {folder}. Do step 1 of the README first."
    ends = Counter(path.suffix.lower() for path in files if path not in readable)
    steps = []
    if ends[".zip"]:
        steps.append(f"{ends['.zip']} zip files there are not unzipped: double click each.")
    if ends[".xls"] + ends[".ods"] + ends[".numbers"]:
        steps.append("Save a copy of the old spreadsheet as .xlsx in the same folder.")
    return " ".join([*steps, "Then try again."]) if steps else ""


def _reviews_by_part(found: Mapping[str, _Found]) -> str:
    def some(names: list[str]) -> str:
        return ", ".join(name[:40] for name in sorted(names)[:5]) or "none"

    return (
        f"Reviews with records: {some([n for n, r in found.items() if r.studies])}\n"
        f"Reviews with criteria: {some([n for n, r in found.items() if r.criteria_texts])}"
    )


def _label_lines(found: Sequence[_Found]) -> list[str]:
    labels: Counter[tuple[str, Step | None]] = Counter()
    for review in found:
        labels.update(review.labels)
    shown = sorted(labels.most_common(20), key=lambda pair: pair[0][0])
    lines = []
    for (written, step), n in shown:
        hows = {None: "not understood, left out", "title_abstract": "not kept"}
        hows["not_included"] = "not kept (not in the review, at whatever step it fell)"
        how = hows.get(step, "kept")
        lines.append(f"  {written[:60]} = {how} ({n} records)")
    if len(labels) > len(shown):
        lines.append(f"  and {len(labels) - len(shown)} more")
    return lines


def _cochrane(folder: Path) -> tuple[list[EvalReview], KeptMeans, list[str]]:
    hidden = (".", "~$")  # the second: a workbook that is open in Excel
    files = sorted(p for p in folder.rglob("*") if p.is_file() and not p.name.startswith(hidden))
    files = [p for p in files if "__MACOSX" not in p.parts]
    readable = [p for p in files if p.suffix.lower() in KINDS]
    simulated = [
        p
        for p in readable
        if "manual" in str(p.relative_to(folder.parent)).lower() or p.stem.endswith(_SIMULATED_FILE)
    ]
    notes = [] if simulated else ["No simulated searches in the download: taken from the main set."]

    found: dict[str, _Found] = defaultdict(_Found)
    seen: list[str] = []
    try:
        for path in simulated or readable:
            seen += _collect_file(path, found, notes)
        if simulated:  # the criteria may stand only in the main set
            lacking = {name for name, review in found.items() if not review.criteria_texts}
            for path in [p for p in readable if p not in simulated] if lacking else []:
                other: dict[str, _Found] = defaultdict(_Found)
                _collect_file(path, other, notes)
                for name in lacking & {n for n, review in other.items() if review.criteria_texts}:
                    other[name].studies = found[name].studies
                    other[name].labels = found[name].labels
                    found[name] = other[name]
    except UnreadableError as reason:
        raise SystemExit(f"{reason}\nNothing was written, nothing was sent.") from None

    usable: list[EvalReview] = []
    why: Counter[str] = Counter()
    held: set[frozenset[Study]] = set()
    for name in sorted(found):
        try:
            review = _cochrane_review(name, found[name])
            records = frozenset(found[name].studies)
            if records in held:
                raise ValueError("have the same records as another one")
        except ValueError as reason:
            why[str(reason)] += 1
        else:
            held.add(records)
            usable.append(review)
    if len(usable) < COCHRANE_REVIEWS:
        ask = "Copy this whole text to whoever helps you with prumo."
        reasons = "".join(f"\n  {n} reviews {reason}" for reason, n in why.most_common())
        others = Counter(p.suffix or p.name for p in files if p not in readable)
        listed = "".join(f"\n  {line}" for line in seen[:20])
        labels = "".join(f"\n{line}" for line in _label_lines(list(found.values())))
        raise SystemExit(
            f"Only {len(usable)} usable Cochrane reviews were found in {folder}; "
            f"{COCHRANE_REVIEWS} are needed. Nothing was written, nothing was sent.\n"
            f"{_what_to_do(folder, files, readable) or ask}\n"
            f"Why:{reasons or ' none'}\n{_reviews_by_part(found)}\nLabels:{labels or ' none'}\n"
            f"Files and their columns:{listed or ' none'}\nFiles not read: {dict(others)}"
        )
    chosen, left_out = _chosen(usable)
    notes += left_out
    print("The labels of the Cochrane files, and how they were read:")
    print("\n".join(_label_lines([found[review.id] for review in chosen])))
    for reason, n in why.most_common():
        print(f"Not used: {n} reviews {reason}.")
    only = {found[review.id].only_included for review in chosen}
    if len(only) > 1:
        raise SystemExit(
            "Some reviews say at which step a record fell and others do not. Put only one of the "
            "two Cochrane downloads in the folder. Nothing was written, nothing was sent."
        )
    means: KeptMeans = "included in the review" if only == {True} else "kept at title and abstract"
    print(f"Kept means {means}.")
    return chosen, means, notes


def seeded_order(usable: Sequence[T]) -> list[T]:
    """All of them in one drawn order: a review that leaves gives its place to the next."""
    return random.Random(SEED).sample(usable, len(usable))


def _chosen(usable: Sequence[EvalReview]) -> tuple[list[EvalReview], list[str]]:
    """The first seven that pass the check of ``CochraneReview``, with their typed criteria."""
    chosen: list[EvalReview] = []
    left_out = []
    nothing = "Nothing was written, nothing was sent."
    for review in seeded_order(usable):
        try:
            typed = COCHRANE[review.id]
        except KeyError:
            raise SystemExit(
                f"{review.id} has no typed criteria in manifest.py. They are never made from the "
                f"published paragraph. Send this text to whoever helps you with prumo. {nothing}"
            ) from None
        kept = [record.sent for record in review.records if record.kept]
        naming = sum(
            bool(typed.excluded_words)
            and re.search(typed.excluded_words or "", f"{r.title}\n{r.abstract}", re.I) is not None
            for r in kept
        )
        said = f"{naming} of {len(kept)} kept records name what its published text excludes"
        if not typed.excluded_words:
            said = "its published text excludes nothing"
        if (naming > MOST_NAMING_EXCLUDED * len(kept)) is not bool(typed.left_out):
            raise SystemExit(
                f"{review.id}: {said}. That and manifest.py do not agree on whether it may be "
                f"used. Send this text to whoever helps you with prumo. {nothing}"
            )
        if typed.left_out:
            left_out.append(
                f"{review.id} ({review.title}) was left out: {typed.left_out} ({said})."
            )
            continue
        print(f"Check of {review.id}: {said}.")
        review.criteria = _typed(typed.criteria)
        review.role = "deciding" if chosen else "trial"
        chosen.append(review)
        if len(chosen) == COCHRANE_REVIEWS:
            return chosen, left_out
    raise SystemExit(f"Only {len(chosen)} Cochrane reviews passed the check. {nothing}")


def _cochrane_review(name: str, found: _Found) -> EvalReview:
    if not found.studies:
        raise ValueError("have no records with a label")
    if not found.criteria_texts:
        raise ValueError("have no selection criteria")
    if len(found.criteria_texts) > 1:
        raise ValueError("have more than one text of criteria")
    if not any(study.sent.title for study in found.studies):
        raise ValueError("have no title for any record: that column is not known")
    steps = {study.step for study in found.studies}
    if "excluded" in steps and "title_abstract" not in steps:
        raise ValueError("do not say at which step a record was excluded")
    if not found.only_included and not steps & {"full_text", "excluded"}:
        raise ValueError("name no record excluded at full text, so which step is not known")
    records = [
        (study.sent, study.step not in ("title_abstract", "not_included"), study.numbers)
        for study in found.studies
    ]
    return _sampled(name, found.title, "deciding", found.question, [], records)


# --- SYNERGY ------------------------------------------------------------------------------


def _works(folder: Path) -> Iterator[Mapping[str, Any]]:
    for path in sorted(folder.glob("works_*.zip")):
        try:
            with zipfile.ZipFile(path) as held:
                for name in held.namelist():
                    if name.endswith(".json"):
                        node = json.loads(held.read(name))
                        yield from node if isinstance(node, list) else [node]
        except (zipfile.BadZipFile, zlib.error, EOFError, json.JSONDecodeError):
            raise SystemExit(f"{path} is damaged. Unzip the SYNERGY download again.") from None


def _abstract(work: Mapping[str, Any]) -> str:
    places = work.get("abstract_inverted_index") or {}
    return " ".join(word for _, word in sorted((at, w) for w, ats in places.items() for at in ats))


def _synergy(folder: Path, source: SynergyReview) -> EvalReview:
    homes = [p.parent for p in folder.resolve().rglob("labels.csv") if p.parent.name == source.name]
    if not homes:
        raise SystemExit(f"{source.name} is not in {folder}. Is the SYNERGY download unzipped?")
    home = next((h for h in homes if "synergy-dataset-v1.0" in h.parts), None)
    if home is None:
        raise SystemExit("This is not version 1.0 of SYNERGY: get it from doi.org/10.34894/HE6NAQ")
    with (home / "labels.csv").open(encoding="utf-8-sig", newline="") as held:
        rows = list(csv.DictReader(held))
    kept = {
        row["openalex_id"]: row["label_included"] == "1"
        for row in rows
        if row.get("openalex_id") and row.get("label_included") in ("0", "1")
    }
    records = {
        work["id"]: (
            MatchRecord(
                title=str(work.get("title") or work.get("display_name") or ""),
                abstract=_abstract(work),
                publication_year=work.get("publication_year"),
                language=work.get("language"),
                article_type=work.get("type"),
            ),
            kept[work["id"]],
        )
        for work in _works(home)
        if work.get("id") in kept
    }
    _whole(source.name, home, lines=len(rows), kept=kept, texts=len(records))
    try:
        return _sampled(
            source.name,
            source.paper,
            "reported",
            source.question,
            _typed(source.criteria),
            [(r, kept, trial_numbers(r.title, r.abstract)) for r, kept in records.values()],
        )
    except ValueError as reason:
        raise SystemExit(f"The records of {source.name} {reason}.") from None


def _whole(name: str, home: Path, *, lines: int, kept: Mapping[str, bool], texts: int) -> None:
    """Refuse a download of which a part is missing: its figures would look like any other."""
    again = "Unzip the SYNERGY download again."
    if not (home / "metadata.json").is_file():
        raise SystemExit(f"{name} has no metadata.json. {again}")
    stated = json.loads((home / "metadata.json").read_text(encoding="utf-8"))["data"]
    if texts != lines:
        raise SystemExit(f"{name} has the text of {texts} of {lines} records. {again}")
    counted = (lines, sum(kept.values()))
    if counted != (stated["n_records"], stated["n_records_included"]):
        raise SystemExit(
            f"{name} has {counted[0]} records, {counted[1]} of them included; its own file says "
            f"{stated['n_records']} and {stated['n_records_included']}. {again}"
        )


# --- the sample ---------------------------------------------------------------------------


def trial_numbers(*texts: object) -> frozenset[str]:
    found = _TRIAL_NUMBERS.findall("\n".join(str(text) for text in texts if text))
    return frozenset(re.sub(r"[\W_]", "", number).upper() for number in found)


def _plain_title(title: str) -> str:
    return re.sub(r"[\W_]+", " ", unicodedata.normalize("NFKC", title).casefold()).strip()


def _sampled(
    name: str,
    title: str,
    role: Role,
    question: str | None,
    criteria: list[MatchCriterion],
    records: Sequence[tuple[MatchRecord, bool, frozenset[str]]],
) -> EvalReview:
    """Up to 50 kept and 150 others with an abstract, by a fixed seed; the totals stay known."""
    kept_numbers = {n for _, kept, numbers in records if kept for n in numbers}
    numbered: dict[tuple[str, int | None], set[str]] = defaultdict(set)
    without = short = 0
    copies: dict[tuple[str, int | None], list[EvalRecord]] = defaultdict(list)
    for sent, kept, numbers in records:
        length = len((sent.abstract or "").strip())
        if length < MIN_ABSTRACT:
            without += not length
            short += length > 0
            continue
        text = f"{sent.title}\n{sent.abstract}"
        key = f"{name}:{hashlib.sha256(text.encode('utf-8')).hexdigest()[:12]}"
        same = (_plain_title(sent.title) or key, sent.publication_year)
        copies[same].append(EvalRecord(id=key, kept=kept, sent=sent))
        numbered[same] |= numbers
    unique: dict[str, EvalRecord] = {}
    same_trial = set()
    for same, group in copies.items():  # a kept copy stands for the others, then the longest one
        best = max(group, key=lambda r: (r.kept, len(r.sent.abstract or ""), r.id))
        if best.kept or best.id not in unique:
            unique[best.id] = best
        if numbered[same] & kept_numbers:
            same_trial.add(best.id)
    merged = sum(map(len, copies.values())) - len(unique)
    same_trial = {key for key in same_trial if not unique[key].kept}
    for key in same_trial:
        del unique[key]
    sides = [
        [unique[k] for k in sorted(unique) if unique[k].kept is side] for side in (True, False)
    ]
    if len(sides[0]) < MIN_KEPT or len(sides[1]) < MIN_OTHERS:
        raise ValueError(f"have fewer than {MIN_KEPT} kept or {MIN_OTHERS} other records with text")
    draw = random.Random(f"{SEED}:{name}")
    sample = [
        record
        for side, size in zip(sides, (KEPT_PER_REVIEW, OTHERS_PER_REVIEW), strict=True)
        for record in draw.sample(side, min(size, len(side)))
    ]
    draw.shuffle(sample)
    return EvalReview(
        id=name,
        title=title,
        role=role,
        question=question,
        criteria=criteria,
        kept_total=len(sides[0]),
        others_total=len(sides[1]),
        without_abstract=without,
        short_abstract=short,
        same_trial=len(same_trial),
        merged=merged,
        records=sample,
    )


def main(argv: Sequence[str]) -> int:
    parser = argparse.ArgumentParser(prog="screening_match_eval.prepare")
    for name, folder in (("--cochrane", "cochrane"), ("--synergy", "synergy"), ("--out", "data")):
        parser.add_argument(name, default=f"{HOME}/{folder}")
    args = parser.parse_args(argv)
    out = outside_the_code(args.out)
    if (out / "frozen.json").exists():
        raise SystemExit(
            f"The reviews in {out} are ready and were already read. Go on with step 5. For a "
            "changed prompt they cannot be used again, in another folder either."
        )
    reviews, means, notes = _cochrane(Path(args.cochrane).expanduser().resolve())
    reviews += [_synergy(Path(args.synergy).expanduser(), source) for source in SYNERGY]
    save_set(out, EvalSet(notes=notes, kept_means=means, reviews=reviews))
    for review in reviews:
        kept = sum(record.kept for record in review.records)
        print(f"\n{review.role.upper()} {review.id}: {review.title}")
        print(
            f"{kept} kept of {review.kept_total}, {len(review.records) - kept} others of ", end=""
        )
        print(f"{review.others_total}")
        print(f"Left out before the sample: {left_out_words([review])}")
        for n, criterion in enumerate(review.criteria, start=1):
            print(f"  {n} [{criterion.kind}] {criterion.text}")
        for change in COCHRANE[review.id].changes if review.role != "reported" else ():
            print(f"  Changed: {change}")
    print("\n" + "\n".join([*notes, f"Ready: {out / 'reviews.json'}. Nothing was sent."]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
