"""Batch PDF attach: which full-text report does each picked file belong to. Reads only."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

MAX_MATCH_FILES = 200

FileMatchStatus = Literal["matched", "ambiguous", "unmatched"]


class FileMatchItem(BaseModel):
    """One picked file: its name (echoed back) and the identifiers read from its metadata."""

    model_config = ConfigDict(extra="forbid")

    filename: str = Field(min_length=1, max_length=500)
    doi: str | None = Field(default=None, max_length=500)
    pmid: str | None = Field(default=None, max_length=50)


class MatchFilesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    files: list[FileMatchItem] = Field(min_length=1, max_length=MAX_MATCH_FILES)


class FileMatchCandidate(BaseModel):
    """A full-text report a file may belong to. Nothing about its screening state."""

    article_id: UUID
    title: str
    has_main: bool = Field(description="The report already has a MAIN file.")


class FileMatchResult(BaseModel):
    """``candidates`` holds one report when ``matched``, two or more when ``ambiguous``, none when ``unmatched``."""

    index: int = Field(ge=0, description="Zero-based position of the file in the request.")
    filename: str
    status: FileMatchStatus
    candidates: list[FileMatchCandidate]


class MatchFilesResult(BaseModel):
    results: list[FileMatchResult] = Field(
        description="One entry per requested file, in request order."
    )
