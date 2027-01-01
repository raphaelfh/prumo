"""
API v1 Router.

Aggregates all API v1 routes.
"""

from fastapi import APIRouter

from app.api.v1.endpoints import (
    ai_policy,
    article_delete,
    article_file_match,
    article_files,
    article_ris_import,
    article_scope,
    article_text_blocks,
    articles,
    articles_export,
    audit,
    duplicates,
    external_selection,
    extraction_analysis,
    extraction_batches,
    extraction_export,
    extraction_instances,
    extraction_runs,
    feedback,
    hitl_configs,
    hitl_sessions,
    invitations,
    llm_engine,
    manager_review_visibility,
    oauth_consent,
    parser_settings,
    personal_access_tokens,
    prisma,
    project_archive,
    project_connections,
    project_delete,
    project_details,
    project_overview,
    project_protocol,
    project_team,
    project_templates,
    protocol_draft,
    pubmed_import,
    pubmed_searches,
    quality_summary,
    register_searches,
    reporting_methods,
    screening,
    screening_ai,
    screening_ai_only,
    screening_terms,
    search_runs,
    search_strategies,
    search_suggestions,
    section_extraction,
    studies,
    template_catalogue,
    template_structure,
    user_connections,
    zotero_import,
)

api_router = APIRouter()

# Registrar routers of the endpoints
# Full paths (/templates/global, /projects/{id}/templates), so no prefix.
api_router.include_router(template_catalogue.router, tags=["template-catalogue"])
api_router.include_router(pubmed_import.router, tags=["imports"])
api_router.include_router(screening.router, tags=["screening"])
api_router.include_router(screening_ai.router, tags=["screening"])
api_router.include_router(screening_ai_only.router, tags=["screening"])
api_router.include_router(screening_terms.router, tags=["screening"])
api_router.include_router(duplicates.router, tags=["duplicates"])
api_router.include_router(external_selection.router, tags=["external-selection"])
api_router.include_router(studies.router, tags=["studies"])
api_router.include_router(prisma.router, tags=["prisma"])
api_router.include_router(quality_summary.router, tags=["quality"])
api_router.include_router(reporting_methods.router, tags=["reporting"])
api_router.include_router(audit.router, tags=["audit"])
api_router.include_router(project_overview.router, tags=["projects"])
api_router.include_router(article_scope.router, tags=["articles"])

api_router.include_router(
    zotero_import.router,
    prefix="/zotero",
    tags=["Zotero Integration"],
)

api_router.include_router(
    section_extraction.router,
    prefix="/extraction/sections",
    tags=["Section Extraction"],
)

api_router.include_router(
    extraction_batches.router,
    prefix="/extraction/batches",
    tags=["extraction-batches"],
)

api_router.include_router(
    extraction_instances.router,
    prefix="/extraction/instances",
    tags=["Extraction Instances"],
)

api_router.include_router(
    user_connections.router,
    prefix="/me",
    tags=["me"],
)

api_router.include_router(
    personal_access_tokens.router,
    prefix="/me",
    tags=["me"],
)

api_router.include_router(
    oauth_consent.router,
    prefix="/oauth",
    tags=["oauth-consent"],
)

api_router.include_router(
    articles_export.router,
    prefix="/articles-export",
    tags=["Articles Export"],
)

api_router.include_router(
    extraction_runs.router,
    prefix="/runs",
    tags=["extraction-runs"],
)

api_router.include_router(
    hitl_sessions.router,
    prefix="/hitl",
    tags=["hitl-sessions"],
)

api_router.include_router(
    project_templates.router,
    prefix="/projects",
    tags=["project-templates"],
)

api_router.include_router(
    template_structure.router,
    prefix="/projects",
    tags=["project-templates"],
)

api_router.include_router(
    hitl_configs.router,
    prefix="/projects",
    tags=["hitl-configs"],
)

api_router.include_router(
    manager_review_visibility.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    parser_settings.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    llm_engine.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    ai_policy.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    project_archive.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    project_details.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    project_protocol.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    protocol_draft.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    article_delete.router,
    prefix="/projects",
    tags=["articles"],
)

api_router.include_router(
    article_file_match.router,
    prefix="/projects",
    tags=["articles"],
)

api_router.include_router(
    article_ris_import.router,
    prefix="/projects",
    tags=["articles"],
)

api_router.include_router(
    pubmed_searches.router,
    prefix="/projects",
    tags=["searches"],
)

api_router.include_router(
    register_searches.router,
    prefix="/projects",
    tags=["searches"],
)

api_router.include_router(
    search_runs.router,
    prefix="/projects",
    tags=["searches"],
)

api_router.include_router(
    search_strategies.router,
    prefix="/projects",
    tags=["searches"],
)

api_router.include_router(
    search_suggestions.router,
    prefix="/projects",
    tags=["searches"],
)

api_router.include_router(
    project_delete.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    project_connections.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    project_team.router,
    prefix="/projects",
    tags=["projects"],
)

api_router.include_router(
    invitations.router,
    prefix="/invitations",
    tags=["projects"],
)

api_router.include_router(
    articles.router,
    prefix="/articles",
    tags=["articles"],
)

api_router.include_router(article_files.router)

api_router.include_router(
    article_text_blocks.router,
    prefix="/article-files",
    tags=["article-text-blocks"],
)

api_router.include_router(
    extraction_export.router,
    prefix="/projects",
    tags=["extraction-export"],
)

api_router.include_router(
    extraction_analysis.router,
    prefix="/projects",
    tags=["extraction-analysis"],
)

api_router.include_router(
    feedback.router,
    prefix="/feedback",
    tags=["Feedback"],
)
