"""Importing this package registers every MCP tool (each module's @agent_tool
runs at import). A new tool module is added to this import line."""

from app.api.mcp.tools import (  # noqa: F401
    ai_run_status,
    ai_runs,
    article_pdf,
    article_text,
    articles,
    catalogue,
    extractions,
    feedback,
    project_details,
    projects,
    readiness,
    review_question,
    search,
    template_draft,
    templates,
)
