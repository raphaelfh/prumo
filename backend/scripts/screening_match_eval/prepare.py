"""Turns the two downloads into ``reviews.json``: nine reviews, sampled. No model, no key.

The page of the Cochrane set does not say how its files look inside. So this reads tables
(csv, tsv, xlsx) and json, knows the usual names of a column, and stops with the names it
found when it cannot tell. It never guesses a label.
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
import zipfile
from collections import Counter, defaultdict
from collections.abc import Iterator, Mapping, Sequence
from pathlib import Path
from typing import Any, Literal

from app.schemas.screening_match import CriterionKind, MatchCriterion, MatchRecord
from screening_match_eval.manifest import (
    COCHRANE_REVIEWS,
    KEPT_PER_REVIEW,
    OTHERS_PER_REVIEW,
    SEED,
    SYNERGY,
    EvalRecord,
    EvalReview,
    EvalSet,
    Role,
    SynergyReview,
    outside_the_code,
    save_set,
)

#: A review with fewer cannot say anything about ranking.
MIN_KEPT = 10
MIN_OTHERS = 50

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
}
_FILES_ABOUT_NOTHING = {"metadata", "meta", "review", "reviews", "studies", "data", "info"}

Step = Literal["included", "full_text", "title_abstract", "excluded"]


def _name(text: object) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(text).lower()).strip("_")


def step_of(value: object) -> Step | None:
    """The step a label names. ``excluded`` alone does not say which, and stays so."""
    text = _name(value)
    if text in ("1", "1_0", "true", "yes"):
        return "included"
    if text == "0_5":
        return "full_text"
    if text in ("0", "0_0", "false", "no"):
        return "title_abstract"
    if text.startswith("includ"):
        return "included"
    if text.startswith("exclu") and "full" in text:
        return "full_text"
    if text.startswith("additional") or (
        text.startswith("exclu") and ("title" in text or "abstract" in text)
    ):
        return "title_abstract"
    return "excluded" if text in ("excluded", "excluded_studies") else None


class _Found:
    """One Cochrane review while its parts are being collected."""

    def __init__(self) -> None:
        self.title = ""
        self.question: str | None = None
        self.criteria: list[MatchCriterion] = []
        self.studies: list[tuple[MatchRecord, Step]] = []
        self.labels: set[tuple[str, Step]] = set()  # as written, and as read


# --- reading the Cochrane files -----------------------------------------------------------


def _rows(path: Path) -> Any:
    """The content of one file: a list of rows, or whatever a json file holds."""
    kind = path.suffix.lower()
    if kind in (".csv", ".tsv"):
        csv.field_size_limit(sys.maxsize)
        with path.open(encoding="utf-8-sig", errors="replace", newline="") as held:
            return list(csv.DictReader(held, delimiter="\t" if kind == ".tsv" else ","))
    if kind == ".xlsx":
        from openpyxl import load_workbook

        rows: list[dict[str, Any]] = []
        for sheet in load_workbook(path, read_only=True).worksheets:
            lines = sheet.iter_rows(values_only=True)
            head = [str(cell) for cell in next(lines, ())]
            rows += [dict(zip(head, line, strict=False)) for line in lines]
        return rows
    text = path.read_text(encoding="utf-8-sig", errors="replace")
    if kind == ".jsonl":
        return [json.loads(line) for line in text.splitlines() if line.strip()]
    return json.loads(text)


def _facts(row: Mapping[str, Any]) -> dict[str, Any]:
    """What ``row`` holds, under the names of ``NAMES``; empty values left out."""
    given = {_name(key): value for key, value in row.items()}
    return {
        fact: next(given[n] for n in names if given.get(n) not in (None, ""))
        for fact, names in NAMES.items()
        if any(given.get(n) not in (None, "") for n in names)
    }


def _collect(node: Any, review: str, label: object, into: dict[str, _Found]) -> None:
    """Walk rows and nested json. ``review`` and ``label`` come from the file or the key above."""
    if isinstance(node, list):
        for item in node:
            _collect(item, review, label, into)
        return
    if not isinstance(node, Mapping):
        return
    facts = _facts(node)
    review = str(facts["review"]) if "review" in facts else review
    label = facts.get("label", label)
    own = step_of(label)
    if "abstract" in facts and "title" in facts and own is not None:
        into[review].studies.append((_record(facts), own))
        into[review].labels.add((str(label), own))
    if "criteria" in facts and not into[review].criteria:
        found = into[review]
        found.criteria = _criteria(facts["criteria"], facts.get("exclusion"))
        found.question = str(facts["question"]).strip() if "question" in facts else None
        title = facts.get("review_title") or (facts.get("title") if own is None else None)
        found.title = str(title or review)
    for key, value in node.items():
        if isinstance(value, list | dict):
            named = not str(key).replace(".", "").isdigit() and step_of(key) is not None
            inner = str(key) if isinstance(value, dict) and not named else review
            _collect(value, inner, key if named else label, into)


def _year(value: object) -> int | None:
    found = re.search(r"\b(1[89]|20)\d\d\b", str(value or ""))
    return int(found.group()) if found else None


def _record(facts: Mapping[str, Any]) -> MatchRecord:
    return MatchRecord(
        title=str(facts["title"]).strip(),
        abstract=str(facts["abstract"]).strip(),
        publication_year=_year(facts.get("year")),
        language=str(facts["language"]) if "language" in facts else None,
        article_type=str(facts["type"]) if "type" in facts else None,
    )


def _criteria(text: Any, exclusion: Any) -> list[MatchCriterion]:
    """The published paragraph, one criterion for each sentence, in its own words.

    A sentence that only excludes is an exclusion criterion. One that says both stays whole,
    as an inclusion: cutting it could turn its meaning around.
    """

    def sentences(value: Any) -> list[str]:
        parts = (
            value if isinstance(value, list) else re.split(r"(?<=[.;])\s+(?=[A-Z])|\n+", str(value))
        )
        return [str(part).strip() for part in parts if str(part).strip()]

    def kind(sentence: str) -> CriterionKind:
        excludes = re.search(r"\bexclu|\bineligible|\bnot eligible", sentence, re.IGNORECASE)
        return (
            "exclusion" if excludes and not re.search(r"\binclu", sentence, re.I) else "inclusion"
        )

    pairs = [(kind(s), s) for s in sentences(text)]
    pairs += [("exclusion", s) for s in sentences(exclusion or [])]
    return [
        MatchCriterion(id=f"c{n}", kind=side, text=sentence)
        for n, (side, sentence) in enumerate(pairs, start=1)
    ]


def _named_by_file(path: Path) -> tuple[str, str | None]:
    """A file for one review names it; ``CD01/included.csv`` names the step, its folder the review."""
    if step_of(path.stem) is not None or _name(path.stem) in _FILES_ABOUT_NOTHING:
        return path.parent.name, path.stem
    return path.stem, None


def _columns(node: Any) -> list[str]:
    while isinstance(node, list) and node:
        node = node[0]
    return [str(key) for key in node][:20] if isinstance(node, Mapping) else []


def _cochrane(folder: Path) -> tuple[list[EvalReview], list[str]]:
    kinds = (".csv", ".tsv", ".xlsx", ".json", ".jsonl")
    files = sorted(p for p in folder.rglob("*") if p.is_file() and not p.name.startswith("."))
    readable = [p for p in files if p.suffix.lower() in kinds and "__MACOSX" not in p.parts]
    simulated = [p for p in readable if "manual" in str(p.relative_to(folder.parent)).lower()]
    notes = [] if simulated else ["No simulated searches in the download: taken from the main set."]

    found: dict[str, _Found] = defaultdict(_Found)
    seen: list[str] = []
    for path in simulated or readable:
        node = _rows(path)
        seen.append(f"{path.name}: {', '.join(_columns(node)) or 'no names'}")
        _collect(node, *_named_by_file(path), found)
    if simulated:  # the criteria may stand only in the main set
        lacking = {name for name, review in found.items() if not review.criteria}
        for path in [p for p in readable if p not in simulated] if lacking else []:
            other: dict[str, _Found] = defaultdict(_Found)
            _collect(_rows(path), *_named_by_file(path), other)
            for name in lacking & {n for n, review in other.items() if review.criteria}:
                other[name].studies = found[name].studies
                other[name].labels = found[name].labels
                found[name] = other[name]

    usable: list[EvalReview] = []
    why: Counter[str] = Counter()
    for name in sorted(found):
        try:
            usable.append(_cochrane_review(name, found[name]))
        except ValueError as reason:
            why[str(reason)] += 1
    if len(usable) < COCHRANE_REVIEWS:
        reasons = "".join(f"\n  {n} reviews {reason}" for reason, n in why.most_common())
        others = Counter(p.suffix or p.name for p in files if p not in readable)
        listed = "".join(f"\n  {line}" for line in seen[:20])
        raise SystemExit(
            f"Only {len(usable)} usable Cochrane reviews were found in {folder}; "
            f"{COCHRANE_REVIEWS} are needed. Nothing was written, nothing was sent.\n"
            f"Copy this whole text to whoever helps you with prumo.\nWhy:{reasons or ' none'}\n"
            f"Files and their columns:{listed or ' none'}\nFiles not read: {dict(others)}"
        )
    chosen = random.Random(SEED).sample(usable, COCHRANE_REVIEWS)
    chosen[0].role = "trial"
    labels = {pair for review in chosen for pair in found[review.id].labels}
    print("The labels of the Cochrane files, and how they were read:")
    for written, step in sorted(labels):
        print(f"  {written} = {'not kept' if step == 'title_abstract' else 'kept'}")
    return chosen, notes


def _cochrane_review(name: str, found: _Found) -> EvalReview:
    if not found.studies:
        raise ValueError("have no records with a label")
    if not found.criteria:
        raise ValueError("have no selection criteria")
    steps = {step for _, step in found.studies}
    if "excluded" in steps and "title_abstract" not in steps:
        raise ValueError("do not say at which step a record was excluded")
    if not steps & {"full_text", "excluded"}:
        raise ValueError("name no record excluded at full text, so which step is not known")
    records = [(record, step != "title_abstract") for record, step in found.studies]
    return _sampled(name, found.title, "deciding", found.question, found.criteria, records)


# --- SYNERGY ------------------------------------------------------------------------------


def _works(folder: Path) -> Iterator[Mapping[str, Any]]:
    for path in sorted(folder.glob("works_*.zip")):
        with zipfile.ZipFile(path) as held:
            for name in held.namelist():
                if name.endswith(".json"):
                    node = json.loads(held.read(name))
                    yield from node if isinstance(node, list) else [node]


def _abstract(work: Mapping[str, Any]) -> str:
    places = work.get("abstract_inverted_index") or {}
    return " ".join(word for _, word in sorted((at, w) for w, ats in places.items() for at in ats))


def _synergy(folder: Path, source: SynergyReview) -> EvalReview:
    homes = [p.parent for p in folder.resolve().rglob("labels.csv") if p.parent.name == source.name]
    if not homes:
        raise SystemExit(f"{source.name} is not in {folder}. Is the SYNERGY download unzipped?")
    if "synergy-dataset-v1.0" not in homes[0].parts:
        raise SystemExit("This is not version 1.0 of SYNERGY: get it from doi.org/10.34894/HE6NAQ")
    kept: dict[str, bool] = {}
    for row in _rows(homes[0] / "labels.csv"):
        if row.get("openalex_id") and row.get("label_included") in ("0", "1"):
            kept[row["openalex_id"]] = row["label_included"] == "1"
    records = [
        (
            MatchRecord(
                title=str(work.get("title") or work.get("display_name") or ""),
                abstract=_abstract(work),
                publication_year=work.get("publication_year"),
                language=work.get("language"),
                article_type=work.get("type"),
            ),
            kept[work["id"]],
        )
        for work in _works(homes[0])
        if work.get("id") in kept
    ]
    criteria = [
        MatchCriterion(id=f"c{n}", kind=kind, text=text)
        for n, (kind, text) in enumerate(source.criteria, start=1)
    ]
    try:
        return _sampled(source.name, source.paper, "reported", source.question, criteria, records)
    except ValueError as reason:
        raise SystemExit(f"The records of {source.name} {reason}.") from None


# --- the sample ---------------------------------------------------------------------------


def _sampled(
    name: str,
    title: str,
    role: Role,
    question: str | None,
    criteria: list[MatchCriterion],
    records: Sequence[tuple[MatchRecord, bool]],
) -> EvalReview:
    """Up to 50 kept and 150 others with an abstract, by a fixed seed; the totals stay known."""
    unique: dict[str, EvalRecord] = {}
    without = 0
    for sent, kept in records:
        if not (sent.abstract or "").strip():
            without += 1
            continue
        text = f"{sent.title}\n{sent.abstract}"
        key = f"{name}:{hashlib.sha256(text.encode('utf-8')).hexdigest()[:12]}"
        kept = kept or (key in unique and unique[key].kept)
        unique[key] = EvalRecord(id=key, kept=kept, sent=sent)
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
        records=sample,
    )


def main(argv: Sequence[str]) -> int:
    parser = argparse.ArgumentParser(prog="screening_match_eval.prepare")
    for name in ("--cochrane", "--synergy", "--out"):
        parser.add_argument(name, required=True)
    args = parser.parse_args(argv)
    out = outside_the_code(args.out)
    if (out / "frozen.json").exists():
        raise SystemExit(
            f"The reviews in {out} are ready and were already read. Go on with step 5. For a "
            "changed prompt they cannot be used again, in another folder either."
        )
    reviews, notes = _cochrane(Path(args.cochrane).expanduser().resolve())
    reviews += [_synergy(Path(args.synergy).expanduser(), source) for source in SYNERGY]
    save_set(out, EvalSet(notes=notes, reviews=reviews))
    for review in reviews:
        kept = sum(record.kept for record in review.records)
        print(f"\n{review.role.upper()} {review.id}: {review.title}")
        print(
            f"{kept} kept of {review.kept_total}, {len(review.records) - kept} others of ", end=""
        )
        print(f"{review.others_total}; {review.without_abstract} without an abstract left out")
        for criterion in review.criteria:
            print(f"  [{criterion.kind}] {criterion.text}")
    print("\n" + "\n".join([*notes, f"Ready: {out / 'reviews.json'}. Nothing was sent."]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
