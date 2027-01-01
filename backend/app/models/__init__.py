"""
SQLAlchemy Models.

Exports all models to ease importing and
to make sure Alembic detects every table.

IMPORTANT: import order matters!
- Base models first (Base, BaseModel)
- Models without dependencies (User, Project)
- Models that depend on others (Article, Extraction, etc.)
"""

# Base models first
# Models that depend on the previous ones
from app.models.agent_action import AgentAction
from app.models.ai_usage_ledger import AiUsageLedger
from app.models.article import Article, ArticleFile, FileRole
from app.models.article_author import (
    ArticleAuthor,
    ArticleAuthorLink,
    ArticleSyncEvent,
    ArticleSyncRun,
)
from app.models.article_duplicate import (
    ArticleDuplicateCheck,
    ArticleDuplicatePair,
    ArticleDuplicateVerdict,
)
from app.models.base import Base, BaseModel, TimestampMixin, UUIDMixin
from app.models.external_selection import ExternalSelection
from app.models.extraction import (
    ExtractionCardinality,
    ExtractionEntityType,
    ExtractionEvidence,
    ExtractionField,
    ExtractionFieldType,
    ExtractionFramework,
    ExtractionRun,
    ExtractionRunStage,
    ExtractionRunStatus,
    ExtractionTemplateGlobal,
    ProjectExtractionTemplate,
)
from app.models.extraction_attempt import ExtractionAttempt  # noqa: F401
from app.models.extraction_batch import ExtractionBatch, ExtractionBatchItem  # noqa: F401
from app.models.extraction_instance import ExtractionInstance
from app.models.extraction_versioning import (
    ConsensusRule,
    ExtractionHitlConfig,
    ExtractionTemplateVersion,
    HitlConfigScopeKind,
    TemplateKind,
)
from app.models.extraction_workflow import (
    ExtractionConsensusDecision,
    ExtractionConsensusMode,
    ExtractionProposalRecord,
    ExtractionProposalSource,
    ExtractionPublishedState,
    ExtractionReviewerDecision,
    ExtractionReviewerDecisionType,
    ExtractionReviewerReady,
    ExtractionReviewerState,
)
from app.models.feedback import FeedbackAttachment, FeedbackReport  # noqa: F401
from app.models.integration import ZoteroIntegration
from app.models.llm_connection import LlmConnection, UserProjectEngine
from app.models.mcp_oauth import McpOAuthClient, McpOAuthRequest, McpOAuthToken
from app.models.personal_access_token import PersonalAccessToken
from app.models.project import Project, ProjectMember, ProjectMemberRole, ReviewType
from app.models.project_invitation import ProjectInvitation
from app.models.protocol_draft import ProtocolDraft, ProtocolDraftUse
from app.models.protocol_mark import ProtocolMark
from app.models.protocol_version import ProtocolVersion
from app.models.screening import (
    ScreeningArbitration,
    ScreeningAssignment,
    ScreeningDecision,
    ScreeningOrder,
    ScreeningPolicy,
)
from app.models.screening_ai import (
    ScreeningAiCheck,
    ScreeningAiCheckRecord,
    ScreeningAiConsent,
    ScreeningAiDecision,
    ScreeningAiRun,
    ScreeningAiSuggestion,
    ScreeningAiView,
)
from app.models.screening_term import ScreeningTerm, ScreeningTermRun
from app.models.search_run import SearchRun
from app.models.search_strategy import SearchStrategy
from app.models.search_strategy_version import SearchStrategyVersion
from app.models.search_suggestion import SearchSuggestionDecision, SearchSuggestionRun
from app.models.study import Study, StudyOverlapFlag, StudyReport

# Models without dependencies (or with minimal dependencies)
from app.models.user import Profile


# Force every table to be registered in the metadata
# This ensures all foreign keys are resolved correctly
def _prepare_metadata() -> None:
    """
    Prepare the SQLAlchemy metadata by registering all tables.

    This ensures all foreign keys are resolved correctly,
    even when there are circular dependencies between models.

    The strategy is to force each model to be processed in the correct order
    by accessing its table attributes, ensuring all foreign keys
    are resolved before dependent models are processed.
    """
    # Force each model to be processed in dependency order
    # This ensures tables are registered before they are referenced

    # 1. Profile first (no dependencies)
    _ = Profile.__table__

    # 2. Project (depends on Profile)
    _ = Project.__table__
    _ = ProjectMember.__table__

    # 3. Article (depends on Project)
    _ = Article.__table__
    _ = ArticleFile.__table__
    _ = ArticleAuthor.__table__
    _ = ArticleAuthorLink.__table__
    _ = ArticleSyncRun.__table__
    _ = ArticleSyncEvent.__table__

    # 4. Extraction models (depend on Article, Project, etc.)
    # Merely accessing the metadata already forces processing of all of them
    _ = Base.metadata.tables


# Prepare the metadata after all imports
_prepare_metadata()

__all__ = [
    # Base
    "Base",
    "BaseModel",
    "TimestampMixin",
    "UUIDMixin",
    "AgentAction",
    "AiUsageLedger",
    "ArticleDuplicateCheck",
    "ArticleDuplicatePair",
    "ArticleDuplicateVerdict",
    "ExternalSelection",
    "ProtocolDraft",
    "ProtocolDraftUse",
    "ProtocolMark",
    "ProtocolVersion",
    "ScreeningAiCheck",
    "ScreeningAiCheckRecord",
    "ScreeningAiConsent",
    "ScreeningAiDecision",
    "ScreeningAiRun",
    "ScreeningAiSuggestion",
    "ScreeningAiView",
    "ScreeningArbitration",
    "ScreeningAssignment",
    "ScreeningDecision",
    "ScreeningOrder",
    "ScreeningPolicy",
    "ScreeningTerm",
    "ScreeningTermRun",
    "SearchRun",
    "SearchStrategy",
    "SearchStrategyVersion",
    "SearchSuggestionDecision",
    "SearchSuggestionRun",
    "Study",
    "StudyOverlapFlag",
    "StudyReport",
    # User
    "Profile",
    # Project
    "Project",
    "ProjectMember",
    "ProjectMemberRole",
    "ProjectInvitation",
    "ReviewType",
    "LlmConnection",
    "PersonalAccessToken",
    "McpOAuthClient",
    "McpOAuthRequest",
    "McpOAuthToken",
    # Article
    "Article",
    "ArticleFile",
    "FileRole",
    "ArticleAuthor",
    "ArticleAuthorLink",
    "ArticleSyncRun",
    "ArticleSyncEvent",
    # Extraction
    "ExtractionTemplateGlobal",
    "ProjectExtractionTemplate",
    "ExtractionEntityType",
    "ExtractionField",
    "ExtractionInstance",
    "ExtractionEvidence",
    "ExtractionRun",
    "ExtractionFramework",
    "ExtractionFieldType",
    "ExtractionCardinality",
    "ExtractionRunStage",
    "ExtractionRunStatus",
    # Extraction versioning
    "ConsensusRule",
    "ExtractionHitlConfig",
    "ExtractionTemplateVersion",
    "HitlConfigScopeKind",
    "TemplateKind",
    # Extraction workflow
    "ExtractionConsensusDecision",
    "ExtractionConsensusMode",
    "ExtractionProposalRecord",
    "ExtractionProposalSource",
    "ExtractionPublishedState",
    "ExtractionReviewerDecision",
    "ExtractionReviewerDecisionType",
    "ExtractionReviewerReady",
    "ExtractionReviewerState",
    # Feedback
    "FeedbackReport",
    "FeedbackAttachment",
    # Integration
    "ZoteroIntegration",
    # User API Keys
    "UserProjectEngine",
]
