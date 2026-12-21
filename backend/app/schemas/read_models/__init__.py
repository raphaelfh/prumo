"""
Read Models (CQRS).

DTOs optimized for reads, with denormalized data.
Used for complex queries with JOINs.
"""

from app.schemas.read_models.article import ArticleDetailReadModel, ArticleListReadModel
from app.schemas.read_models.project import ProjectDetailReadModel, ProjectListReadModel

__all__ = [
    "ArticleListReadModel",
    "ArticleDetailReadModel",
    "ProjectListReadModel",
    "ProjectDetailReadModel",
]
