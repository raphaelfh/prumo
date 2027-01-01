"""The names of the files that a person downloads."""

from datetime import UTC, datetime

import pytest

from app.services.exports.file_name import export_file_name, file_name_part

_TITLE = (
    "Effectiveness of exercise interventions for chronic low back pain in adults: "
    "a systematic review and meta-analysis"
)


@pytest.mark.parametrize(
    ("name", "part"),
    [
        ("My Project / 2026", "My_Project_2026"),
        ("Revisão sistemática", "Revisao_sistematica"),
        ("系统评价", ""),
        # At a word, as the frontend's projectSlug.
        (_TITLE, "Effectiveness_of_exercise_interventions_for"),
        ("a" * 50 + " b", "a" * 50),
        ("a" * 80, "a" * 50),
    ],
)
def test_a_name_is_made_safe_and_cut_at_a_word(name: str, part: str) -> None:
    assert file_name_part(name) == part


def test_an_extracted_export_stays_under_the_path_limit_of_windows() -> None:
    at = datetime(2027, 1, 1, tzinfo=UTC)
    folder = export_file_name(_TITLE * 3, "articles", extension="zip", generated_at=at)
    longest_folder_of_an_article = "x" * 77
    path = "\\".join(
        ["C:", "Users", "maria.fernandes", "Downloads", folder, longest_folder_of_an_article, ""]
    )
    # What is left for the name of a PDF.
    assert 260 - len(path) >= 60
