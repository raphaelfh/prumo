"""Downloads in the forms a spreadsheet takes: each is read rightly, or refused in words.

Everything here is made up. A form that is read wrongly without a word is the one failure
the comparison cannot show later.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from openpyxl import Workbook
from screening_match_eval import prepare
from screening_match_eval.manifest import SYNERGY, EvalReview, load_set

from tests.unit.test_screening_match_eval import (
    CRITERIA_TEXT,
    FILL,
    _cochrane,
    _csv,
    _prepare,
    _synergy,
    typed,  # noqa: F401 - the fixture that gives made-up reviews their criteria
)

HEAD = ["review_id", "title", "abstract", "label"]
NAMES = [f"CD{i:03}" for i in range(7)]
Lines = list[list[Any]]


def _lines(review: Any, kept: int = 20, others: int = 60) -> Lines:
    labels: list[Any] = ([1, 0.5] * kept)[:kept] + [0] * others
    return [
        [review, f"{review} study {i}", f"Text {i} of {review} {FILL}", label]
        for i, label in enumerate(labels)
    ]


def _book(path: Path, sheets: dict[str, Lines], *, merged: tuple[str, ...] = ()) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    book = Workbook()
    book.remove(book.active)  # type: ignore[arg-type]
    for name, lines in sheets.items():
        sheet = book.create_sheet(name)
        for line in lines:
            sheet.append(line)
        for cells in merged if name == "Studies" else ():
            sheet.merge_cells(cells)
    book.save(path)


def _criteria(names: list[Any]) -> Lines:
    return [["review_id", "review_title", "selection_criteria"]] + [
        [name, f"Review {name}", CRITERIA_TEXT] for name in names
    ]


@pytest.fixture
def made(tmp_path: Path) -> Callable[[], list[EvalReview]]:
    """Prepares what stands in ``c`` and gives the seven Cochrane reviews."""

    def run() -> list[EvalReview]:
        assert _prepare(tmp_path / "c", _synergy(tmp_path / "s"), tmp_path / "data") == 0
        reviews = [r for r in load_set(tmp_path / "data").reviews if r.role != "reported"]
        assert len(reviews) == 7
        return reviews

    return run


@pytest.fixture
def refused(tmp_path: Path) -> Callable[[], str]:
    synergy = _synergy(tmp_path / "s")

    def run() -> str:
        with pytest.raises(SystemExit) as stopped:
            _prepare(tmp_path / "c", synergy, tmp_path / "data")
        assert not (tmp_path / "data").exists()
        return str(stopped.value.code)

    return run


Made = Callable[[], list[EvalReview]]
Refused = Callable[[], str]


def _totals(reviews: list[EvalReview]) -> set[tuple[int, int, int]]:
    return {(r.kept_total, r.others_total, r.without_abstract) for r in reviews}


# --- read rightly --------------------------------------------------------------------------


def test_a_workbook_with_a_title_blank_lines_and_merged_heads(tmp_path: Path, made: Made) -> None:
    top: Lines = [
        ["Manual search data, version of 2024"],
        [],
        ["review_id", "Study", None, "label"],  # Study over two columns, the others over two lines
        [None, "title", "abstract", None],
    ]
    studies = [line for name in NAMES for line in [*_lines(name), []]]
    _book(
        tmp_path / "c" / "manual.xlsx",
        {"About": [["Read me first"]], "Studies": top + studies, "Reviews": _criteria(NAMES)},
        merged=("B3:C3", "A3:A4", "D3:D4"),
    )

    reviews = made()

    assert _totals(reviews) == {(20, 60, 0)}
    assert {r.title for r in reviews} == {f"Review {n}" for n in NAMES}
    assert all(r.sent.title.startswith(f"{v.id} study") for v in reviews for r in v.records)


def test_a_sheet_that_states_a_wrong_size_is_read_to_its_end(tmp_path: Path, made: Made) -> None:
    import re
    import zipfile

    whole = tmp_path / "whole.xlsx"
    studies = [HEAD, *(line for name in NAMES for line in _lines(name))]
    _book(whole, {"Studies": studies, "Reviews": _criteria(NAMES)})
    (tmp_path / "c").mkdir()
    with (
        zipfile.ZipFile(whole) as old,
        zipfile.ZipFile(tmp_path / "c" / "manual.xlsx", "w") as new,
    ):
        for name in old.namelist():
            new.writestr(
                name, re.sub(rb'<dimension ref="[^"]+"', b'<dimension ref="A1"', old.read(name))
            )

    assert _totals(made()) == {(20, 60, 0)}


def test_one_sheet_for_each_review(tmp_path: Path, made: Made) -> None:
    sheets = {name: [HEAD[1:], *(line[1:] for line in _lines(name))] for name in NAMES}
    _book(tmp_path / "c" / "manual.xlsx", {**sheets, "Reviews": _criteria(NAMES)})

    reviews = made()

    assert {r.id for r in reviews} == set(NAMES)
    assert _totals(reviews) == {(20, 60, 0)}


def test_one_workbook_for_each_review_with_a_sheet_for_each_step(
    tmp_path: Path, made: Made
) -> None:
    for name in NAMES:
        plain = [line[1:3] for line in _lines(name)]
        _book(
            tmp_path / "c" / "manual" / f"{name}.xlsx",
            {
                "Info": [["objective", "selection criteria"], ["To assess.", CRITERIA_TEXT]],
                "Included": [["Title", "Abstract"], *plain[:10]],
                "Excluded full text": [["Title", "Abstract"], *plain[10:20]],
                "Additional": [["Title", "Abstract"], *plain[20:]],
            },
        )

    reviews = made()

    assert _totals(reviews) == {(20, 60, 0)}
    assert {r.question for r in reviews} == {"To assess."}


def test_files_named_by_a_number_are_reviews_and_not_labels(tmp_path: Path, made: Made) -> None:
    for number in range(7):
        rows = [
            dict(zip(HEAD[1:], line[1:], strict=True)) | {"criteria": CRITERIA_TEXT}
            for line in _lines(number)
        ]
        path = tmp_path / "c" / "manual" / f"{number}.csv"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(_csv(rows), encoding="utf-8")

    assert {r.id for r in made()} == {str(n) for n in range(7)}


@pytest.mark.parametrize("encoding", ["utf-8-sig", "utf-16", "cp1252"])
def test_a_csv_as_a_spreadsheet_saves_it(tmp_path: Path, made: Made, encoding: str) -> None:
    """Semicolons, a comma in 0,5, and the letters of another country."""
    folder = _cochrane(tmp_path / "c", reviews=7)
    for path in list(folder.iterdir()):
        text = path.read_text(encoding="utf-8").replace("Text", "Größe in Zürich")
        text = text.replace("excluded after full-text screening", '"0,5"')
        text = text.replace("excluded during title and abstract screening", "0")
        rows = [line for line in text.splitlines() if line]
        head, body = rows[0].replace(",", ";"), rows[1:]
        if "studies" in path.name:
            body = [";".join(line.split(",", 3)) for line in body]
            path.write_text("sep=;\n" + "\n".join([head, *body]), encoding=encoding)

    reviews = made()

    assert {(r.kept_total, r.others_total) for r in reviews} == {(60, 200)}
    assert all("Größe in Zürich" in (r.sent.abstract or "") for v in reviews for r in v.records)


def test_a_record_without_an_abstract_is_counted_however_the_gap_is_written(
    tmp_path: Path, made: Made
) -> None:
    gaps = [None, "", " ", "NA", "nan", "N/A", "No abstract available", "#NAME?"]
    studies = [
        [name, f"{name} gap {n}", gap, 0] for name in NAMES for n, gap in enumerate(gaps)
    ] + [line for name in NAMES for line in _lines(name)]
    _book(tmp_path / "c" / "manual.xlsx", {"S": [HEAD, *studies], "R": _criteria(NAMES)})

    assert _totals(made()) == {(20, 60, len(gaps))}


def test_a_json_gap_and_half_a_letter_do_not_reach_a_record(tmp_path: Path, made: Made) -> None:
    folder = tmp_path / "c" / "manual"
    folder.mkdir(parents=True)
    for name in NAMES:
        rows: list[dict[str, Any]] = [dict(zip(HEAD, line, strict=True)) for line in _lines(name)]
        rows[0]["abstract"] = f"Half \ud83d a letter {FILL}"
        rows.append({"review_id": name, "title": "Gap", "abstract": float("nan"), "label": 0})
        rows.append({"review_id": name, "selection_criteria": CRITERIA_TEXT})
        # one row on each line, though it is called .json
        (folder / f"{name}.json").write_text("\n".join(map(json.dumps, rows)), encoding="utf-8")

    reviews = made()

    assert _totals(reviews) == {(20, 60, 1)}
    json.dumps([r.model_dump() for r in reviews], ensure_ascii=False).encode("utf-8")


def test_a_review_number_is_one_number_in_a_table_and_in_a_workbook(
    tmp_path: Path, made: Made
) -> None:
    numbers = list(range(4501, 4508))
    rows = [dict(zip(HEAD, line, strict=True)) for n in numbers for line in _lines(f"{n}.0")]
    (tmp_path / "c").mkdir()
    (tmp_path / "c" / "manual.csv").write_text(_csv(rows), encoding="utf-8")
    _book(tmp_path / "c" / "reviews.xlsx", {"R": _criteria(numbers)})

    assert {r.id for r in made()} == {str(n) for n in numbers}


def test_labels_that_are_not_understood_are_shown_with_their_number(
    tmp_path: Path, made: Made, capsys: pytest.CaptureFixture[str]
) -> None:
    more = [[n, f"{n} more {i}", "Text", "ongoing"] for n in NAMES for i in range(3)]
    studies = [line for name in NAMES for line in _lines(name)]
    _book(tmp_path / "c" / "manual.xlsx", {"S": [HEAD, *studies, *more], "R": _criteria(NAMES)})

    assert _totals(made()) == {(20, 60, 0)}

    shown = capsys.readouterr().out
    assert "0.5 = kept (70 records)" in shown
    assert "0 = not kept (420 records)" in shown
    assert "ongoing = not understood, left out (21 records)" in shown


def test_reviews_that_could_not_be_used_are_counted_with_the_reason(
    tmp_path: Path, made: Made, capsys: pytest.CaptureFixture[str]
) -> None:
    few = _lines("CD900", kept=4)
    studies = [line for name in NAMES for line in _lines(name)] + few
    criteria = _criteria([*NAMES, "CD900"])
    _book(tmp_path / "c" / "manual.xlsx", {"S": [HEAD, *studies], "R": criteria})

    assert "CD900" not in {r.id for r in made()}

    assert "Not used: 1 reviews have fewer than 10 kept" in capsys.readouterr().out


def test_the_lock_file_of_an_open_workbook_is_not_read(tmp_path: Path, made: Made) -> None:
    folder = _cochrane(tmp_path / "c", reviews=7)
    (folder / "~$manual.xlsx").write_bytes(b"someone")
    assert _totals(made())


# --- refused in words ----------------------------------------------------------------------


@pytest.mark.parametrize("label", [-1, "-1", "2", "1?", "excluded at title/abstract, no full text"])
def test_a_label_that_only_looks_like_a_known_one_is_not_read(label: object) -> None:
    assert prepare.step_of(label) is None


def test_numbers_are_read_however_they_are_written() -> None:
    assert [prepare.step_of(v) for v in ("1.00", "0.50", "0,5", " 0 ")] == [
        "included",
        "full_text",
        "full_text",
        "title_abstract",
    ]


def test_a_review_name_that_stands_only_on_its_first_line_is_refused(
    tmp_path: Path, refused: Refused
) -> None:
    studies = [
        [name if n == 0 else None, *line[1:]]
        for name in NAMES
        for n, line in enumerate(_lines(name))
    ]
    _book(tmp_path / "c" / "manual.xlsx", {"S": [HEAD, *studies], "R": _criteria(NAMES)})

    said = refused()

    assert "manual.xlsx, sheet S, line 3" in said and "merged" in said


@pytest.mark.parametrize(
    ("head", "names"),
    [
        (["review_id", "Title", "title", "abstract", "label"], "two columns are called title"),
        (["review_id", "title", "study title", "abstract", "label"], "title and study title"),
    ],
)
def test_two_columns_for_one_fact_are_refused(
    tmp_path: Path, refused: Refused, head: list[str], names: str
) -> None:
    studies = [[line[0], "Of the review", *line[1:]] for n in NAMES for line in _lines(n)]
    _book(tmp_path / "c" / "manual.xlsx", {"S": [head, *studies], "R": _criteria(NAMES)})

    assert names in refused()


def test_two_label_columns_that_disagree_are_refused(tmp_path: Path, refused: Refused) -> None:
    studies = [[*line, "included"] for n in NAMES for line in _lines(n)]
    _book(
        tmp_path / "c" / "manual.xlsx", {"S": [[*HEAD, "status"], *studies], "R": _criteria(NAMES)}
    )
    assert "label and status" in refused()


def test_records_whose_title_column_is_not_known_are_refused(
    tmp_path: Path, refused: Refused
) -> None:
    studies = [line for name in NAMES for line in _lines(name)]
    head = ["review_id", "name of paper", "abstract", "label"]
    _book(tmp_path / "c" / "manual.xlsx", {"S": [head, *studies], "R": _criteria(NAMES)})

    said = refused()

    assert "no title" in said and "name of paper" in said


def test_two_texts_of_criteria_for_one_review_are_refused(tmp_path: Path, refused: Refused) -> None:
    studies = [line for name in NAMES for line in _lines(name)]
    criteria = _criteria(NAMES) + [[n, f"Review {n}", "We included children."] for n in NAMES]
    _book(tmp_path / "c" / "manual.xlsx", {"S": [HEAD, *studies], "R": criteria})

    assert "more than one text of criteria" in refused()


def test_the_same_review_under_two_names_counts_once(tmp_path: Path, refused: Refused) -> None:
    lines = [line for name in NAMES[:6] for line in _lines(name)]
    lines += [["CD000 copy", *line[1:]] for line in _lines("CD000")]
    names = [*NAMES[:6], "CD000 copy"]
    _book(tmp_path / "c" / "manual.xlsx", {"S": [HEAD, *lines], "R": _criteria(names)})

    said = refused()

    assert "Only 6 usable" in said and "same records" in said


def test_a_quotation_mark_that_never_closes_is_refused(tmp_path: Path, refused: Refused) -> None:
    folder = _cochrane(tmp_path / "c", reviews=8)
    path = folder / "manual_studies.csv"
    lines = path.read_text(encoding="utf-8").splitlines()
    lines[2_000] = lines[2_000].replace("Text", '"Text')
    path.write_text("\n".join(lines), encoding="utf-8")

    assert "quotation mark" in refused()


def test_lines_whose_cells_shifted_are_left_out_and_noted(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = _cochrane(tmp_path / "c", reviews=7)
    path = folder / "manual_studies.csv"
    text = path.read_text(encoding="utf-8")
    path.write_text(text + "CD001,A title, cut in two,Text,included\n", encoding="utf-8")

    assert _prepare(folder, _synergy(tmp_path / "s"), tmp_path / "data") == 0

    assert "manual_studies.csv: 1 lines have more cells" in capsys.readouterr().out


def test_a_damaged_workbook_is_named(tmp_path: Path, refused: Refused) -> None:
    _cochrane(tmp_path / "c")
    (tmp_path / "c" / "manual.xlsx").write_bytes(b"PK not a workbook")
    assert "manual.xlsx could not be opened" in refused()


def test_an_empty_folder_and_a_zip_say_what_to_do(tmp_path: Path, refused: Refused) -> None:
    assert "Do step 1" in refused()
    (tmp_path / "c").mkdir()
    assert "Do step 1" in refused()
    (tmp_path / "c" / "data.zip").write_bytes(b"PK")
    assert "double click" in refused()
    (tmp_path / "c" / "old.xls").write_bytes(b"x")
    assert "Save a copy" in refused()


def test_names_that_do_not_meet_are_shown(tmp_path: Path, refused: Refused) -> None:
    studies = [line for name in NAMES for line in _lines(name)]
    criteria = _criteria([f"{n}.pub2" for n in NAMES])
    _book(tmp_path / "c" / "manual.xlsx", {"S": [HEAD, *studies], "R": criteria})

    said = refused()

    assert "CD000, CD001" in said and "CD000.pub2" in said


# --- SYNERGY -------------------------------------------------------------------------------


def _home(folder: Path) -> Path:
    return _synergy(folder) / "synergy-dataset-v1.0" / SYNERGY[0].name


def test_a_synergy_review_with_a_missing_part_is_refused(tmp_path: Path) -> None:
    home = _home(tmp_path / "s")
    labels = home / "labels.csv"
    labels.write_text(labels.read_text(encoding="utf-8") + "https://openalex.org/W999,0\n")
    with pytest.raises(SystemExit, match="80 of 81 records"):
        prepare._synergy(tmp_path / "s", SYNERGY[0])


def test_a_synergy_review_is_held_against_its_own_counts(tmp_path: Path) -> None:
    home = _home(tmp_path / "s")
    stated = {"data": {"n_records": 80, "n_records_included": 13}}
    (home / "metadata.json").write_text(json.dumps(stated), encoding="utf-8")
    with pytest.raises(SystemExit, match="13"):
        prepare._synergy(tmp_path / "s", SYNERGY[0])


def test_a_damaged_synergy_zip_is_named(tmp_path: Path) -> None:
    (_home(tmp_path / "s") / "works_1.zip").write_bytes(b"PK")
    with pytest.raises(SystemExit, match=r"works_1\.zip"):
        prepare._synergy(tmp_path / "s", SYNERGY[0])


def test_another_version_beside_the_right_one_does_no_harm(tmp_path: Path) -> None:
    _synergy(tmp_path / "s" / "a", "synergy-dataset-v2.0")
    _synergy(tmp_path / "s" / "b")
    assert prepare._synergy(tmp_path / "s", SYNERGY[0]).kept_total == 12


# --- the owner's commands ------------------------------------------------------------------


def test_the_commands_know_the_folders_of_the_readme(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from screening_match_eval import runner

    monkeypatch.setenv("HOME", str(tmp_path))
    home = tmp_path / "prumo-comparison"
    _cochrane(home / "cochrane")
    _synergy(home / "synergy")

    assert prepare.main([]) == 0
    model = ["--provider", "openai", "--model", "gpt-5.6-luna"]
    assert runner.main([*model, "--dry-run"], environ={}) == 0

    assert "Nothing was sent" in capsys.readouterr().out
    assert sorted(p.name for p in home.iterdir()) == ["cochrane", "data", "synergy"]
