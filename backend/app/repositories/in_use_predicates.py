"""The row-level half of "in use" for an external selection and a study-report link.

One home, so that ``external_selection_service``, ``study_service`` and
``duplicate_repository`` ask the same question. None of them binds a project: the
caller adds that. Imports models only.
"""

from __future__ import annotations

from app.models.external_selection import ExternalSelection
from app.models.study import StudyReport

ACTIVE_SELECTION = ExternalSelection.removed_at.is_(None)
LIVE_REPORT_LINK = StudyReport.removed_at.is_(None)
