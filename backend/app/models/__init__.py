"""
SQLAlchemy Models.

Exporta todos os modelos for facilitar importacao e
garantir que o Alembic detecte todas as tabelas.

IMPORTANTE: A ordem de importacao importa!
- Modelos base primeiro (Base, BaseModel)
- Modelos sem dependencias (User, Project)
- Modelos que dependem de outros (Article, Extraction, etc.)
"""

# Base models primeiro
# Modelos que dependem of the anteriores
from app.models.agent_action import AgentAction
from app.models.ai_usage_ledger import AiUsageLedger
from app.models.article import Article, ArticleFile, FileRole
from app.models.article_author import (
    ArticleAuthor,
    ArticleAuthorLink,
    ArticleSyncEvent,
    ArticleSyncRun,
)
from app.models.article_duplicate import ArticleDuplicateVerdict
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
from app.models.screening import ScreeningArbitration, ScreeningAssignment, ScreeningDecision
from app.models.screening_ai import ScreeningAiRun, ScreeningAiSuggestion
from app.models.study import Study, StudyOverlapFlag, StudyReport

# Modelos sem dependencias (ou with dependencias minimas)
from app.models.user import Profile


# Forca o registro de todas as tabelas in the metadata
# Isso garante que todas as foreign keys sejam resolvidas corretamente
def _prepare_metadata() -> None:
    """
    Prepara o metadata do SQLAlchemy registrando todas as tabelas.

    Isso garante que todas as foreign keys sejam resolvidas corretamente,
    mesmo quando ha dependencias circulares entre modelos.

    A estrategia e forcar o processamento de cada modelo in the ordem correta
    acessando seus atributos de tabela, garantindo que todas as foreign keys
    sejam resolvidas antes de processar modelos dependentes.
    """
    # Forcar o processamento de cada modelo in the ordem de dependencia
    # Isso garante que as tabelas sejam registradas antes de serem referenciadas

    # 1. Profile primeiro (sem dependencias)
    _ = Profile.__table__

    # 2. Project (depende de Profile)
    _ = Project.__table__
    _ = ProjectMember.__table__

    # 3. Article (depende de Project)
    _ = Article.__table__
    _ = ArticleFile.__table__
    _ = ArticleAuthor.__table__
    _ = ArticleAuthorLink.__table__
    _ = ArticleSyncRun.__table__
    _ = ArticleSyncEvent.__table__

    # 4. Extraction models (dependem de Article, Project, etc.)
    # Apenas acessar o metadata ja forca o processamento de todos
    _ = Base.metadata.tables


# Executar preparacao do metadata apos todas as importacoes
_prepare_metadata()

__all__ = [
    # Base
    "Base",
    "BaseModel",
    "TimestampMixin",
    "UUIDMixin",
    "AgentAction",
    "AiUsageLedger",
    "ArticleDuplicateVerdict",
    "ExternalSelection",
    "ScreeningAiRun",
    "ScreeningAiSuggestion",
    "ScreeningArbitration",
    "ScreeningAssignment",
    "ScreeningDecision",
    "Study",
    "StudyOverlapFlag",
    "StudyReport",
    # User
    "Profile",
    # Project
    "Project",
    "ProjectMember",
    "ProjectMemberRole",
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
