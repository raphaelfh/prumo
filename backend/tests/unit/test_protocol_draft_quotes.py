"""A fact reaches the protocol only when its words stand in the person's text."""

from __future__ import annotations

import time

import pytest

from app.services.protocol_draft_quotes import quoted_fact

F = "protocol_metadata.funding"
C = "protocol_metadata.named_contact"
E = "protocol_metadata.named_contact_email"
U = "protocol_metadata.published_protocol_url"
D = "protocol_metadata.start_date"
R_ID = "protocol_metadata.registration_id"
STATUS = "protocol_metadata.review_status"
COUNTRY = "protocol_metadata.country"
SEARCH_URL = "protocol_metadata.published_search_url"

CASES = {
    "present, across a line break": (
        F,
        "Grant 12/345 of the Health Fund",
        "Funding: grant 12/345 of the\nHealth Fund.",
        "Grant 12/345 of the Health Fund",
    ),
    "absent": (F, "National Science Fund", "Funding: Health Fund.", None),
    "reworded": (F, "Funded by the Health Fund", "The Health Fund pays for it.", None),
    "part of other words": (C, "Ana Lima", "Contact: Mariana Limalde", None),
    "curly quotes and full width": (
        F,
        'The "A" Fund',
        "the \u201cA\u201d \uff26und",
        'The "A" Fund',
    ),
    "after an em dash": (F, "Health Fund", "One funder\u2014Health Fund\u2014paid.", "Health Fund"),
    "stored stripped": (C, "  Ana Lima ", "Contact: Ana Lima.", "Ana Lima"),
    "two characters": (C, "Li", "Contact: Li", None),
    "nothing": (C, "  ", "Contact: Li", None),
    "a registration number": (
        R_ID,
        "CRD42026000001",
        "PROSPERO CRD42026000001.",
        "CRD42026000001",
    ),
    "one digit off": (R_ID, "CRD42026000009", "PROSPERO CRD42026000001.", None),
    "a number cut at a hyphen": (R_ID, "ACTRN126", "Number ACTRN126-22000.", None),
    "a number cut at a comma": (F, "500 thousand", "A grant of 1,500 thousand.", None),
    "a number cut at a soft hyphen": (R_ID, "CRD4202", "CRD4202\u00ad6000001", None),
    "a number cut at a zero width joiner": (R_ID, "CRD4202", "CRD4202\u200d6000001", None),
    "an address cut at its start": (E, "lima@uni.br", "Mail ana.lima@uni.br today", None),
    "an address cut at its end": (E, "ana@uni.br", "Mail ana@uni.br.au today", None),
    "a whole address": (E, "ana.lima@uni.br", "(ana.lima@uni.br).", "ana.lima@uni.br"),
    "a link cut at its path": (U, "https://x.org/p", "See https://x.org/p/12", None),
    "a link cut at its query": (U, "https://x.org/p", "See https://x.org/p?id=12", None),
    "half of a double surname": (C, "Lima", "Contact: Ana Silva-Lima", None),
    "words written": (D, "3 April 2026", "Start: 3 April 2026", "2026-04-03"),
    "another form, one reading": (D, "2026-04-03", "Start: April 3rd, 2026", "2026-04-03"),
    "a short month": (D, "2026-09-03", "Start: 3rd Sept. 2026", "2026-09-03"),
    "ambiguous in the text": (D, "2026-04-03", "Start: 03/04/2026", None),
    "ambiguous, the other order": (D, "2026-03-04", "Start: 03/04/2026", None),
    "ambiguous in the value": (D, "03/04/2026", "Start: 3 April 2026", None),
    "ambiguous, word for word": (D, "03/04/2026", "Start: 03/04/2026", "03/04/2026"),
    "day first": (D, "2026-04-13", "Start: 13/04/2026", "2026-04-13"),
    "month first": (D, "2026-04-13", "Start: 04.13.2026", "2026-04-13"),
    "day and month equal": (D, "2026-04-04", "Start: 04-04-2026", "2026-04-04"),
    "the second date of a range": (D, "2026-12-31", "13/01/2026-31/12/2026", "2026-12-31"),
    "a month only": (D, "January 2026", "Start: January 2026", "January 2026"),
    "a day the text does not give": (D, "2026-01-01", "Start: January 2026", None),
    "an impossible day": (D, "2026-02-30", "Start: 30 February 2026", None),
    "a two digit year": (D, "2026-04-13", "Start: 13/04/26", None),
    "a day cut from another": (D, "2026-04-03", "Start: 13 April 2026", None),
    "a numeric date cut short": (D, "4/2026", "Start: 13/4/2026", None),
    "inside a longer number": (D, "2026-04-03", "Ref 7.13.04.2026-04-031", None),
    "a right-to-left mark in a name": (C, "Ana Lima", "Contact: Ana\u200f Lima", "Ana Lima"),
    "a byte order mark inside": (C, "Ana Lima", "Ana\ufeff Lima", "Ana Lima"),
    "a soft hyphen in a word": (
        F,
        "Health Foundation",
        "Health Foun\xaddation",
        "Health Foundation",
    ),
    "a number cut at a mark": (R_ID, "CRD4202", "CRD4202\u200e6000001", None),
    "an id after a slash": (
        R_ID,
        "CRD42026000001",
        "https://x.org/view/CRD42026000001",
        "CRD42026000001",
    ),
    "an id after an equals sign": (
        R_ID,
        "CRD42026000001",
        "https://x.org/r?ID=CRD42026000001",
        "CRD42026000001",
    ),
    "an id before a slash": (R_ID, "CRD42026000001", "x.org/CRD42026000001/v2", None),
    "two capitals": (COUNTRY, "UK", "Country: UK", "UK"),
    "two letters not in capitals": (COUNTRY, "Uk", "Country: Uk", None),
    "capitals are not a common word": (F, "WHO", "we include people who smoke", None),
    "capitals as written": (F, "AIDS", "Funding: AIDS trust", "AIDS"),
    "capitals not as written": (F, "AIDS", "hearing aids", None),
    "a date without a digit": (D, "Start", "Start: soon", None),
    "an id without a digit": (R_ID, "PROSPERO", "PROSPERO registration pending", None),
    "an email without an at sign": (E, "Ana Lima", "Contact: Ana Lima", None),
    "a short fact on one line": (C, "Ana Maria\n  Lima", "Ana Maria\nLima", "Ana Maria Lima"),
    "a long fact keeps its lines": (
        F,
        "Health Fund.\nGrant 1.",
        "Health Fund.\nGrant 1.",
        "Health Fund.\nGrant 1.",
    ),
    "a link before a slash and a dot": (
        U,
        "https://x.org/abcd",
        "at https://x.org/abcd/.",
        "https://x.org/abcd",
    ),
    "a link then a new line": (
        U,
        "https://x.org/p",
        "https://x.org/p\nThe search",
        "https://x.org/p",
    ),
    "a link before a list": (U, "https://x.org/p", "https://x.org/p\n- Embase", "https://x.org/p"),
    "a link cut before a slash and query": (U, "https://x.org/p", "https://x.org/p/?id=12", None),
    "a link cut before a port": (U, "https://x.org", "https://x.org:80/p", None),
    "a link cut before a tilde": (U, "https://x.org/a", "https://x.org/a~b", None),
    "a link cut at a wrap": (U, "https://x.org/", "https://x.org/\npath", None),
    "a link cut before its wrapped slash": (U, "https://x.org", "https://x.org/\npath", None),
    "a link cut where the next line goes on": (
        SEARCH_URL,
        "https://x.org/a",
        "https://x.org/a\n/b",
        None,
    ),
    "digits after a slash": (R_ID, "0123", "Protocol 2025/0123", None),
    "a grant number after a slash": (R_ID, "345", "Grant 12/345", None),
    "a DOI after its host": (
        R_ID,
        "10.17605/OSF.IO/ABCD",
        "https://doi.org/10.17605/OSF.IO/ABCD",
        "10.17605/OSF.IO/ABCD",
    ),
    "a link ending in a slash before a line of words": (
        U,
        "https://osf.io/abcd/",
        "Protocol: https://osf.io/abcd/\nFunding: Health Fund",
        "https://osf.io/abcd/",
    ),
    "a link without its slash before a line of words": (
        U,
        "https://osf.io/abcd",
        "https://osf.io/abcd/\nFunding: Health Fund",
        "https://osf.io/abcd",
    ),
}


@pytest.mark.parametrize(("key", "value", "text", "stored"), CASES.values(), ids=CASES.keys())
def test_a_quoted_fact(key: str, value: str, text: str, stored: str | None) -> None:
    assert quoted_fact(key, value, text) == stored


def test_an_absent_fact_in_a_long_repetitive_text_is_cheap() -> None:
    text, value = "aaaa " * 60_000, "aaaa " * 30_000 + "b"
    spent = []
    for _ in range(3):
        started = time.process_time()
        assert quoted_fact(F, value, text) is None
        spent.append(time.process_time() - started)
    assert min(spent) < 1.0


# (value, the text, the stored status)
STATUSES = {
    "PROSPERO's own form": ("Review Ongoing", "Review status\tReview Ongoing\tCountry", "ongoing"),
    "on the next line": ("Ongoing", "Review status\nOngoing", "ongoing"),
    "after a blank line": ("Ongoing", "Review status:\n\nOngoing\nCountry: Brazil", "ongoing"),
    "after a colon": ("ongoing", "Review status: ongoing", "ongoing"),
    "after a dash": ("ongoing", "Status – ongoing", "ongoing"),
    "with a dot": ("ongoing.", "Status: ongoing.", "ongoing"),
    "in a pipe table": ("ongoing", "| Status | ongoing |", "ongoing"),
    "status of the review": ("ongoing", "Status of the review: ongoing", "ongoing"),
    "status of the systematic review": (
        "ongoing",
        "Status of the systematic review: ongoing",
        "ongoing",
    ),
    "value with its label": ("Review status: ongoing", "Review status: ongoing", "ongoing"),
    "with a comma": (
        "completed, not published",
        "Review status: completed, not published",
        "completed_not_published",
    ),
    "being updated": (
        "published and being updated",
        "Status: published and being updated",
        "completed_published_being_updated",
    ),
    "discontinued": ("discontinued", "Status: discontinued", "discontinued"),
    "pt": ("em andamento", "Status da revisão\tEm andamento", "ongoing"),
    "pt adjective": ("em andamento", "Status da revisão sistemática: em andamento", "ongoing"),
    "pt situação": ("Em andamento", "Situação da revisão de escopo: Em andamento", "ongoing"),
    "pt decomposed": ("em andamento", "Status da revisa\u0303o: em andamento", "ongoing"),
    "pt em curso": ("em curso", "Status: em curso", "ongoing"),
    "pt masculine": (
        "Concluído e publicado",
        "Status: Concluído e publicado",
        "completed_published",
    ),
    "pt unpublished": (
        "concluída, não publicada",
        "Status da revisão: concluída, não publicada",
        "completed_not_published",
    ),
    "pt stopped": ("interrompido", "Status: interrompido", "discontinued"),
    "pt descontinuada": ("descontinuada", "Situação da revisão: descontinuada", "discontinued"),
    "es": ("en curso", "Estado de la revisión: En curso", "ongoing"),
    "es adjective": ("en progreso", "Estado de la revisión sistemática: en progreso", "ongoing"),
    "es scoping": ("en curso", "Estado de la revisión de alcance - en curso", "ongoing"),
    "es completada": (
        "completada y publicada",
        "Status: completada y publicada",
        "completed_published",
    ),
    "es unpublished": (
        "completada y no publicada",
        "Status: completada y no publicada",
        "completed_not_published",
    ),
    "es masculine": (
        "finalizado, no publicado",
        "Status: finalizado, no publicado",
        "completed_not_published",
    ),
    "es stopped": ("interrumpida", "Estado de la revisión: interrumpida", "discontinued"),
}


@pytest.mark.parametrize(("value", "text", "stored"), STATUSES.values(), ids=STATUSES.keys())
def test_a_status_under_its_label(value: str, text: str, stored: str) -> None:
    assert quoted_fact(STATUS, value, text) == stored


# (value, a text that states no status under a label)
NO_STATUS = {
    "prose": ("ongoing", "The review is ongoing."),
    "prose with adjective": ("ongoing", "This systematic review is ongoing."),
    "prose passive": ("completed and published", "The review has been completed and published."),
    "prose pt": ("em andamento", "A revisão está em andamento."),
    "prose es": ("en curso", "La revisión está en curso."),
    "bare lead": ("Review in progress", "Review in progress"),
    "negated": ("ongoing", "The review is not ongoing."),
    "no review": ("ongoing", "No systematic review is ongoing on this topic."),
    "no similar review": ("in progress", "We found no similar review in progress."),
    "another review": ("ongoing", "A similar Cochrane review is ongoing."),
    "no review in progress": ("in progress", "There is no review in progress"),
    "neither": ("ongoing", "Neither review is ongoing"),
    "no longer": ("ongoing", "The review is no longer ongoing"),
    "review ongoing evidence": ("ongoing", "Review ongoing evidence"),
    "review as a verb": ("ongoing", "We will review ongoing trials"),
    "ongoing trials": ("ongoing", "We will search registers for ongoing trials."),
    "treatment": ("discontinued", "participants who discontinued treatment"),
    "trials in progress": ("in progress", "trials in progress"),
    "trials completed": ("completed and published", "Trials completed and published before 2020"),
    "cut before updated": ("completed published", "Review Completed published and being updated"),
    "pt none": ("em andamento", "Não encontramos revisão em andamento sobre o tema."),
    "pt another group": ("em andamento", "A revisão está em andamento por outro grupo"),
    "pt updating": (
        "concluída e publicada",
        "A revisão foi concluída e publicada e está em atualização",
    ),
    "pt studies": ("em andamento", "Buscaremos estudos em andamento."),
    "es none": ("en curso", "No se identificó una revisión en curso"),
    "es negated": ("interrumpida", "La revisión no fue interrumpida"),
    "recruitment status": ("ongoing", "Recruitment status: ongoing"),
    "trial status": ("completed and published", "Trial status: completed and published"),
    "review stage": ("ongoing", "Review stage: ongoing"),
    "bare situação": ("em andamento", "Situação: em andamento"),
    "label inside a line": ("ongoing", "Funding: none. Status: ongoing"),
    "either of two": ("ongoing", "Status: ongoing or completed"),
    "the whole choice list": (
        "ongoing",
        "Review status: Ongoing / Completed not published / Discontinued",
    ),
    "more after a comma": ("em andamento", "Status: em andamento, ensaios clínicos"),
    "studies after it": ("ongoing", "Status: ongoing studies were listed"),
    "negated value": ("not ongoing", "Status: not ongoing"),
    "another cell follows": ("ongoing", "Status\tCountry\nongoing\tBrazil"),
    "not the stated one": ("discontinued", "Review status: ongoing"),
    "completed alone": ("completed", "Status: completed"),
    "pt completed alone": ("concluída", "Status: concluída"),
    "es completed alone": ("concluida", "Status: concluida"),
    "pt not started": ("não iniciada", "Status: não iniciada"),
    "es not started": ("no iniciada", "Status: no iniciada"),
}


@pytest.mark.parametrize(("value", "text"), NO_STATUS.values(), ids=NO_STATUS.keys())
def test_a_status_no_label_states(value: str, text: str) -> None:
    assert quoted_fact(STATUS, value, text) is None
