"""
Integration tests for database queries.

These tests validate:
- Read queries on existing tables
- Record counts
- Joins between tables
"""

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


@pytest.mark.asyncio
class TestProjectsQueries:
    """Tests for queries on the projects table."""

    async def test_count_projects(self, db_session: AsyncSession) -> None:
        """Count existing projects."""
        result = await db_session.execute(text("SELECT COUNT(*) FROM projects"))
        row = result.fetchone()
        assert row is not None
        # May have 0 or more projects
        assert row[0] >= 0

    async def test_select_projects_with_owner(self, db_session: AsyncSession) -> None:
        """Projects query joined with the creator."""
        result = await db_session.execute(
            text("""
                SELECT p.id, p.name, p.review_type, pr.full_name as owner_name
                FROM projects p
                LEFT JOIN profiles pr ON p.created_by_id = pr.id
                LIMIT 10
            """)
        )
        rows = result.fetchall()
        # May return 0 or more rows
        assert isinstance(rows, list)


@pytest.mark.asyncio
class TestArticlesQueries:
    """Tests for queries on the articles table."""

    async def test_count_articles(self, db_session: AsyncSession) -> None:
        """Count existing articles."""
        result = await db_session.execute(text("SELECT COUNT(*) FROM articles"))
        row = result.fetchone()
        assert row is not None
        assert row[0] >= 0

    async def test_select_articles_with_project(self, db_session: AsyncSession) -> None:
        """Articles query joined with the project."""
        result = await db_session.execute(
            text("""
                SELECT a.id, a.title, a.created_at, p.name as project_name
                FROM articles a
                LEFT JOIN projects p ON a.project_id = p.id
                LIMIT 10
            """)
        )
        rows = result.fetchall()
        assert isinstance(rows, list)


@pytest.mark.asyncio
class TestExtractionQueries:
    """Tests for queries on the extraction tables."""

    async def test_count_extraction_templates(self, db_session: AsyncSession) -> None:
        """Count global extraction templates."""
        result = await db_session.execute(text("SELECT COUNT(*) FROM extraction_templates_global"))
        row = result.fetchone()
        assert row is not None
        assert row[0] >= 0

    async def test_count_extraction_entity_types(self, db_session: AsyncSession) -> None:
        """Count entity types."""
        result = await db_session.execute(text("SELECT COUNT(*) FROM extraction_entity_types"))
        row = result.fetchone()
        assert row is not None
        assert row[0] >= 0

    async def test_templates_with_entity_types(self, db_session: AsyncSession) -> None:
        """Templates query with entity types."""
        result = await db_session.execute(
            text("""
                SELECT 
                    t.id,
                    t.name as template_name,
                    e.name as entity_name,
                    e.description
                FROM extraction_templates_global t
                LEFT JOIN extraction_entity_types e ON t.id = e.template_id
                ORDER BY t.name, e.name
                LIMIT 20
            """)
        )
        rows = result.fetchall()
        assert isinstance(rows, list)


@pytest.mark.asyncio
class TestIntegrationQueries:
    """Tests for queries on the integration tables."""

    async def test_count_zotero_integrations(self, db_session: AsyncSession) -> None:
        """Count Zotero integrations."""
        result = await db_session.execute(text("SELECT COUNT(*) FROM zotero_integrations"))
        row = result.fetchone()
        assert row is not None
        assert row[0] >= 0


@pytest.mark.asyncio
class TestComplexQueries:
    """Tests for complex queries with multiple joins."""

    async def test_project_summary_query(self, db_session: AsyncSession) -> None:
        """Project summary query with counts."""
        result = await db_session.execute(
            text("""
                SELECT 
                    p.id,
                    p.name,
                    p.review_type,
                    COUNT(DISTINCT a.id) as article_count,
                    COUNT(DISTINCT pm.user_id) as member_count
                FROM projects p
                LEFT JOIN articles a ON p.id = a.project_id
                LEFT JOIN project_members pm ON p.id = pm.project_id
                GROUP BY p.id, p.name, p.review_type
                ORDER BY p.created_at DESC
                LIMIT 5
            """)
        )
        rows = result.fetchall()
        assert isinstance(rows, list)
