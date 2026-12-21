.PHONY: help setup start start-remote start-cloud _print-env-banner supabase-migrate verify-remote-db stop restart status backend frontend supabase install install-backend install-frontend logs logs-backend logs-frontend clean reset-db health db-migrate db-migrate-remote db-rollback db-history db-current db-generate db-setup db-seed db-seed-screening db-fresh dev dev-remote e2e-local test-backend-e2e hooks

# Variables
BACKEND_DIR := backend
FRONTEND_DIR := .
SUPABASE_DIR := supabase
BACKEND_PORT := 8000
FRONTEND_PORT := 8080
# Root Makefile may `include .env` and export DATABASE_URL for local Supabase; backend reads `backend/.env`.
# Strip inherited DB URLs so Pydantic loads credentials from backend/.env only.
BACKEND_DB_ENV_FILTER := env -u DATABASE_URL -u DIRECT_DATABASE_URL -u SUPABASE_DATABASE_URL

# Load variables from .env (if present) and export them to Make commands
ifneq (,$(wildcard .env))
include .env
export
endif

# Output colors (optional, works in modern terminals)
GREEN := \033[0;32m
YELLOW := \033[0;33m
RED := \033[0;31m
NC := \033[0m # No Color

##@ Main Commands

help: ## Show this help message
	@echo "$(GREEN)Prumo - Available Commands$(NC)"
	@echo ""
	@awk 'BEGIN {FS = ":.*##"; printf "\n"} /^[a-zA-Z_-]+:.*?##/ { printf "  $(YELLOW)%-20s$(NC) %s\n", $$1, $$2 } /^##@/ { printf "\n$(GREEN)%s$(NC)\n", substr($$0, 5) } ' $(MAKEFILE_LIST)

setup: ## Set up the complete environment (first time)
	@echo "$(GREEN)🔧 Setting up the development environment...$(NC)"
	@./scripts/setup.sh
	@$(MAKE) hooks

hooks: ## Install git hooks (pre-push quality gate)
	@git config core.hooksPath .githooks
	@chmod +x .githooks/* 2>/dev/null || true
	@echo "$(GREEN)✅ Git hooks installed (core.hooksPath=.githooks)$(NC)"

start: ## Start all LOCAL services (Supabase Docker + Backend + Frontend)
	@echo "$(GREEN)🚀 Starting Prumo (LOCAL environment)$(NC)"
	@$(MAKE) _print-env-banner ENV_LABEL=LOCAL
	@$(MAKE) supabase-start
	@echo "$(YELLOW)⏳ Waiting for Supabase to start...$(NC)"
	@sleep 5
	@$(MAKE) supabase-migrate
	@$(MAKE) backend-start
	@$(MAKE) frontend-start
	@echo "$(GREEN)✅ All LOCAL services started!$(NC)"
	@$(MAKE) status

start-cloud: start-remote ## Alias for start-remote (more explicit)

_print-env-banner:
	@echo ""
	@echo "$(YELLOW)╭──────────────────────────────────────────────╮$(NC)"
	@echo "$(YELLOW)│$(NC) Environment: $(GREEN)$(ENV_LABEL)$(NC)"
	@echo "$(YELLOW)│$(NC) backend/.env DATABASE_URL must point at this target"
	@echo "$(YELLOW)╰──────────────────────────────────────────────╯$(NC)"
	@echo ""

supabase-migrate: ## Apply Supabase migrations (auth/storage) to the local database
	@echo "$(GREEN)📜 Applying local Supabase migrations...$(NC)"
	@if ( cd $(SUPABASE_DIR) && supabase db push --local >/dev/null 2>&1 ); then \
		echo "  via supabase db push --local"; \
	else \
		echo "$(YELLOW)ℹ️  supabase db push --local unavailable; applying via psql.$(NC)"; \
		for f in $$(ls -1 $(SUPABASE_DIR)/migrations/*.sql 2>/dev/null); do \
			echo "  -> $$f"; \
			docker exec -i supabase_db_supabase_local psql -U postgres -d postgres -v ON_ERROR_STOP=0 -q < "$$f" >/dev/null 2>&1 || true; \
		done; \
	fi
	@echo "$(GREEN)✅ Supabase migrations applied$(NC)"

start-remote: verify-remote-db ## Start the environment with REMOTE Supabase (Backend + Frontend only)
	@echo "$(RED)⚠️  WARNING: starting the backend against REMOTE Supabase$(NC)"
	@$(MAKE) _print-env-banner ENV_LABEL=REMOTE
	@$(MAKE) backend-start
	@$(MAKE) frontend-start
	@echo "$(GREEN)✅ Backend and Frontend started (REMOTE Supabase)$(NC)"
	@$(MAKE) status

verify-remote-db: ## Check that DATABASE_URL points at a remote host before start-remote
	@echo "$(YELLOW)🔎 Validating the remote database configuration...$(NC)"
	@cd $(BACKEND_DIR) && $(BACKEND_DB_ENV_FILTER) uv run python -c "from app.core.config import settings; from urllib.parse import urlparse; import sys; raw=settings.DIRECT_DATABASE_URL or settings.DATABASE_URL.unicode_string(); p=urlparse(raw); host=(p.hostname or '').lower(); port=p.port; local_hosts={'127.0.0.1','localhost'}; is_local=host in local_hosts or (host=='' and port in (5432,54322)); has_placeholder=('<' in host) or ('>' in host) or ('project_ref' in host) or ('db.<project_ref>.supabase.co' in host); uses_ssl='sslmode=' in (p.query or '') or 'ssl=' in (p.query or ''); \
print(f'  Detected host: {host or \"(empty)\"}:{port or \"(no port)\"}'); \
print(f'  Usa DIRECT_DATABASE_URL: {bool(settings.DIRECT_DATABASE_URL)}'); \
print(f'  SSL em query string: {uses_ssl}'); \
print(f'  Host with placeholder: {has_placeholder}'); \
sys.exit(1 if (is_local or has_placeholder) else 0)" || { \
		echo "$(RED)❌ DATABASE_URL/DIRECT_DATABASE_URL is invalid for remote use.$(NC)"; \
		echo "$(YELLOW)➡️  Set a valid remote URL in the backend environment (backend/.env or exported variables).$(NC)"; \
		echo "$(YELLOW)➡️  Do not use literal placeholders such as <project_ref> in the URL.$(NC)"; \
		echo "$(YELLOW)Example (Supabase pooler): postgresql://...pooler.supabase.com:5432/postgres?sslmode=require$(NC)"; \
		exit 1; \
	}
	@echo "$(GREEN)✅ Remote configuration validated$(NC)"

stop: ## Stop all services
	@echo "$(RED)🛑 Stopping all services...$(NC)"
	@$(MAKE) backend-stop || true
	@$(MAKE) frontend-stop || true
	@$(MAKE) supabase-stop || true
	@echo "$(GREEN)✅ All services stopped$(NC)"

restart: stop start ## Restart all services

status: ## Check the status of all services
	@echo "$(GREEN)📊 Service Status$(NC)"
	@echo ""
	@echo "$(YELLOW)Supabase:$(NC)"
	@cd $(SUPABASE_DIR) && supabase status 2>/dev/null || echo "  ❌ Not running"
	@echo ""
	@echo "$(YELLOW)Backend (FastAPI):$(NC)"
	@healthy=0; attempts=10; elapsed=0; \
	for i in $$(seq 1 $$attempts); do \
		if curl -s "http://localhost:$(BACKEND_PORT)/health" > /dev/null 2>&1; then \
			healthy=1; \
			break; \
		fi; \
		sleep 1; \
		elapsed=$$i; \
	done; \
	if [ $$healthy -eq 1 ]; then \
		echo "  ✅ Running at http://localhost:$(BACKEND_PORT)"; \
	else \
		echo "  ❌ Not responding"; \
	fi
	@echo ""
	@echo "$(YELLOW)Frontend (React/Vite):$(NC)"
	@curl -s -o /dev/null -w "  %{http_code}" http://localhost:$(FRONTEND_PORT) > /dev/null 2>&1 && \
		echo " ✅ Running at http://localhost:$(FRONTEND_PORT)" || \
		echo "  ❌ Not responding"
	@echo ""

##@ Individual Services

backend: backend-start ## Start the backend only
backend-start: ## Start the FastAPI backend
	@echo "$(GREEN)🔧 Starting Backend...$(NC)"
	@if curl -s "http://localhost:$(BACKEND_PORT)/health" > /dev/null 2>&1; then \
		echo "$(YELLOW)ℹ️  Backend is already healthy on port $(BACKEND_PORT), it will not be restarted.$(NC)"; \
		true; \
	else \
		stale_pids="$$(lsof -ti:$(BACKEND_PORT) 2>/dev/null || true)"; \
		if [ -n "$$stale_pids" ]; then \
			echo "$(YELLOW)🧹 Cleaning up orphaned processes on port $(BACKEND_PORT): $$stale_pids$(NC)"; \
			echo "$$stale_pids" | xargs kill -9 2>/dev/null || true; \
			true; \
		fi; \
		(cd $(BACKEND_DIR) && $(BACKEND_DB_ENV_FILTER) uv run uvicorn app.main:app --reload --port $(BACKEND_PORT)) & \
	fi

backend-stop: ## Stop the backend
	@echo "$(YELLOW)🛑 Stopping Backend...$(NC)"
	@lsof -ti:$(BACKEND_PORT) | xargs kill -9 2>/dev/null || echo "  Backend was already stopped"

frontend: frontend-start ## Start the frontend only
frontend-start: ## Start the React/Vite frontend
	@echo "$(GREEN)🎨 Starting Frontend...$(NC)"
	@if lsof -iTCP:$(FRONTEND_PORT) -sTCP:LISTEN -n -P > /dev/null 2>&1; then \
		echo "$(YELLOW)ℹ️  Frontend is already running on port $(FRONTEND_PORT), it will not be restarted.$(NC)"; \
		true; \
	else \
		cd $(FRONTEND_DIR) && npm run dev & \
	fi

frontend-stop: ## Stop the frontend
	@echo "$(YELLOW)🛑 Stopping Frontend...$(NC)"
	@lsof -ti:$(FRONTEND_PORT) | xargs kill -9 2>/dev/null || echo "  Frontend was already stopped"

supabase: supabase-start ## Start Supabase only
supabase-start: ## Start local Supabase
	@echo "$(GREEN)🗄️  Starting Supabase...$(NC)"
	@cd $(SUPABASE_DIR) && supabase start

supabase-stop: ## Stop Supabase
	@echo "$(YELLOW)🛑 Stopping Supabase...$(NC)"
	@cd $(SUPABASE_DIR) && supabase stop

supabase-restart: supabase-stop supabase-start ## Restart Supabase

##@ Installation

install: install-backend install-frontend ## Install all dependencies
	@echo "$(GREEN)✅ All dependencies installed$(NC)"

install-backend: ## Install backend dependencies
	@echo "$(GREEN)📦 Installing Backend dependencies...$(NC)"
	@cd $(BACKEND_DIR) && uv sync --extra dev

install-frontend: ## Install frontend dependencies
	@echo "$(GREEN)📦 Installing Frontend dependencies...$(NC)"
	@cd $(FRONTEND_DIR) && npm install

##@ Logs

logs: ## Show logs for all services
	@echo "$(GREEN)📋 Service Logs$(NC)"
	@echo ""
	@echo "$(YELLOW)Supabase:$(NC)"
	@cd $(SUPABASE_DIR) && supabase logs 2>/dev/null || echo "  No logs available"

logs-backend: ## Show backend logs (last 50 lines)
	@echo "$(GREEN)📋 Backend Logs$(NC)"
	@lsof -ti:$(BACKEND_PORT) > /dev/null 2>&1 && \
		echo "  Backend is running (check the terminal where it was started)" || \
		echo "  Backend is not running"

logs-frontend: ## Show frontend logs (last 50 lines)
	@echo "$(GREEN)📋 Frontend Logs$(NC)"
	@lsof -ti:$(FRONTEND_PORT) > /dev/null 2>&1 && \
		echo "  Frontend is running (check the terminal where it was started)" || \
		echo "  Frontend is not running"

##@ Utilities

health: ## Check the health of all services
	@echo "$(GREEN)🏥 Health Check$(NC)"
	@echo ""
	@echo "$(YELLOW)Backend:$(NC)"
	@curl -s http://localhost:$(BACKEND_PORT)/health || echo "  ❌ No response"
	@echo ""
	@echo "$(YELLOW)Frontend:$(NC)"
	@curl -s -o /dev/null -w "  Status: %{http_code}\n" http://localhost:$(FRONTEND_PORT) || echo "  ❌ No response"

reset-db: ## Reset the Supabase database (CAUTION: deletes all data)
	@echo "$(RED)⚠️  WARNING: This will delete all data in the database!$(NC)"
	@read -p "Are you sure? (y/N): " confirm && [ "$$confirm" = "y" ] || exit 1
	@cd $(SUPABASE_DIR) && supabase db reset

##@ Migrations (Alembic)

db-migrate: ## Apply all pending migrations (alembic upgrade head)
	@echo "$(GREEN)🧬 Applying Alembic migrations...$(NC)"
	@cd $(BACKEND_DIR) && env -u DATABASE_URL -u SUPABASE_DATABASE_URL uv run alembic upgrade head
	@cd $(BACKEND_DIR) && env -u DATABASE_URL -u SUPABASE_DATABASE_URL uv run python -m app.infrastructure.privileges apply

db-rollback: ## Roll back the last migration (alembic downgrade -1)
	@echo "$(YELLOW)⏪ Rolling back the last migration...$(NC)"
	@cd $(BACKEND_DIR) && env -u DATABASE_URL -u SUPABASE_DATABASE_URL uv run alembic downgrade -1

db-history: ## Show the migration history (alembic history --verbose)
	@cd $(BACKEND_DIR) && env -u DATABASE_URL -u SUPABASE_DATABASE_URL uv run alembic history --verbose

db-current: ## Show the current database revision (alembic current)
	@cd $(BACKEND_DIR) && env -u DATABASE_URL -u SUPABASE_DATABASE_URL uv run alembic current

db-generate: ## Generate a new migration via autogenerate — usage: make db-generate MSG="add_users_table"
	@if [ -z "$(MSG)" ]; then echo "$(RED)❌ Provide a message: make db-generate MSG=\"your_message\"$(NC)"; exit 1; fi
	@echo "$(GREEN)✨ Generating migration: $(MSG)$(NC)"
	@cd $(BACKEND_DIR) && env -u DATABASE_URL -u SUPABASE_DATABASE_URL uv run alembic revision --autogenerate -m "$(MSG)"

db-setup: ## Full database setup: supabase db reset + alembic upgrade head
	@echo "$(GREEN)🔄 Resetting the database and applying all migrations...$(NC)"
	@cd $(SUPABASE_DIR) && supabase db reset
	@echo "$(YELLOW)⏳ Waiting for PostgreSQL to be ready...$(NC)"
	@for i in $$(seq 1 30); do \
		pg_isready -h 127.0.0.1 -p 54322 -U postgres -q && break; \
		echo "  Waiting... ($$i/30)"; \
		sleep 1; \
	done
	@$(MAKE) db-migrate
	@echo "$(GREEN)✅ Database ready$(NC)"

db-seed: ## Run the seed (CHARMS + PROBAST + QUADAS-2 + other base data). Idempotent.
	@echo "$(GREEN)🌱 Applying seed (global templates + base data)...$(NC)"
	@cd $(BACKEND_DIR) && env -u DATABASE_URL -u SUPABASE_DATABASE_URL uv run python -m app.seed

db-seed-screening: ## Local only: a screening project with a conflict (refuses a non-local DATABASE_URL)
	@cd $(BACKEND_DIR) && env -u DATABASE_URL -u SUPABASE_DATABASE_URL uv run python -m app.seed_screening

db-fresh: ## Reset + migrate + seed in a single command (AI-friendly dev cycle)
	@echo "$(GREEN)🌀 Database rebuilt end to end — reset + migrate + seed$(NC)"
	@$(MAKE) db-setup
	@$(MAKE) db-seed
	@echo "$(GREEN)✅ Done. Schema at head, seed applied, base data present.$(NC)"

db-migrate-remote: ## Apply Alembic migrations to the REMOTE database (uses DATABASE_URL from the root .env)
	@echo "$(YELLOW)⚠️  Applying Alembic migrations to REMOTE database...$(NC)"
	@if [ -z "$(DATABASE_URL)" ]; then echo "$(RED)❌ DATABASE_URL is not set in the root .env$(NC)"; exit 1; fi
	@cd $(BACKEND_DIR) && uv run alembic upgrade head

clean: ## Remove temporary files and caches
	@echo "$(YELLOW)🧹 Cleaning temporary files...$(NC)"
	@cd $(FRONTEND_DIR) && rm -rf node_modules/.vite dist
	@cd $(BACKEND_DIR) && find . -type d -name __pycache__ -exec rm -r {} + 2>/dev/null || true
	@cd $(BACKEND_DIR) && find . -type f -name "*.pyc" -delete 2>/dev/null || true
	@echo "$(GREEN)✅ Cleanup complete$(NC)"

migrate: ## Apply migrations LOCALLY (Supabase CLI)
	@echo "$(GREEN)🧬 Applying migrations (local)...$(NC)"
	@bash scripts/apply_and_test_migration.sh

migrate-remote: ## Apply migrations to REMOTE Supabase via DATABASE_URL (no link; uses Docker if needed)
	@echo "$(GREEN)🧬 Applying migrations (remote)...$(NC)"
	@if [ -z "$$DATABASE_URL" ]; then \
		echo "$(RED)❌ DATABASE_URL is not set.$(NC)"; \
		echo "$(YELLOW)Example: DATABASE_URL='postgresql://<USER>:<PASSWORD>@<HOST>:5432/<DB>?sslmode=require' make migrate-remote$(NC)"; \
		exit 1; \
	fi
	@bash scripts/apply_and_test_migration.sh


##@ Development

dev: start ## Alias for start (starts the development environment)

dev-remote: start-remote ## Alias for start-remote (remote Supabase)

test-backend: ## Run backend tests
	@echo "$(GREEN)🧪 Running Backend tests...$(NC)"
	@cd $(BACKEND_DIR) && uv run pytest

test-frontend: ## Run frontend tests
	@echo "$(GREEN)🧪 Running Frontend tests...$(NC)"
	@cd $(FRONTEND_DIR) && npm run test:run

test-backend-e2e: ## Run backend e2e tests (pytest -m e2e)
	@echo "$(GREEN)🧪 Running Backend E2E tests...$(NC)"
	@cd $(BACKEND_DIR) && uv run pytest -m e2e

e2e-local: ## Run the local frontend E2E suite
	@echo "$(GREEN)🧪 Running local E2E (Playwright)...$(NC)"
	@cd $(FRONTEND_DIR) && npm run test:e2e:local

lint-backend: ## Run the backend linter
	@echo "$(GREEN)🔍 Running the Backend linter...$(NC)"
	@cd $(BACKEND_DIR) && uv run ruff check .
	@cd $(BACKEND_DIR) && uv run ruff format --check .
	@# mypy ratchet, verbatim from CI (ci.yml "Run MyPy"): no NEW (file, code) pair vs .mypy_baseline
	@cd $(BACKEND_DIR) && { uv run mypy app --ignore-missing-imports || true; } | uv run python ../scripts/mypy_baseline.py --baseline .mypy_baseline

lint-frontend: ## Run the frontend linter
	@echo "$(GREEN)🔍 Running the Frontend linter...$(NC)"
	@cd $(FRONTEND_DIR) && npm run lint

lint: lint-backend lint-frontend ## Run the linter for all services

##@ Quality loop (architectural fitness functions + autonomous loop)

verify: quality-scan ## Alias for quality-scan — the canonical one-command green/red gate

quality-scan: ## Run verify_all.sh (lint + tests + fitness scripts) — no LLM
	@echo "$(GREEN)🔬 Quality scan: running deterministic gates...$(NC)"
	@bash scripts/verify_all.sh

quality-fitness: ## Run only the fitness scripts in scripts/fitness/
	@echo "$(GREEN)🔬 Fitness functions only...$(NC)"
	@bash scripts/fitness/run_all.sh

quality-loop: ## Print instructions for invoking the quality-loop inside Claude Code
	@echo "$(YELLOW)The full quality loop requires Claude Code's Skill tool:$(NC)"
	@echo "  Skill architectural-quality-loop --scope \"<glob>\""
	@echo ""
	@echo "$(YELLOW)For autonomous cadence (in Claude Code):$(NC)"
	@echo "  /loop 30m Skill architectural-quality-loop --scope \"<glob>\""
	@echo ""
	@echo "$(YELLOW)For deterministic-only sweep (no LLM):$(NC)"
	@echo "  make quality-scan         # full verify_all.sh"
	@echo "  make quality-fitness      # only scripts/fitness/run_all.sh"

quality-mutation: ## Run mutation testing on the extraction services (slow; 20–40 min)
	@echo "$(GREEN)🧬 Mutation testing on extraction services...$(NC)"
	@bash scripts/run_mutation_tests.sh

quality-clean: ## Remove converged run dirs older than 30 days + git worktree prune
	@echo "$(YELLOW)🧹 Cleaning orphaned quality-loop artefacts...$(NC)"
	@git worktree prune
	@find docs/superpowers/quality-runs/ -maxdepth 1 -type d -mtime +30 -name "*-converged" -exec rm -rf {} + 2>/dev/null || true
	@echo "Done."

##@ Useful URLs

urls: ## Show important service URLs
	@echo "$(GREEN)🔗 Service URLs$(NC)"
	@echo ""
	@echo "$(YELLOW)Frontend:$(NC)"
	@echo "  http://localhost:$(FRONTEND_PORT)"
	@echo ""
	@echo "$(YELLOW)Backend:$(NC)"
	@echo "  API: http://localhost:$(BACKEND_PORT)"
	@echo "  Health: http://localhost:$(BACKEND_PORT)/health"
	@echo "  Docs: http://localhost:$(BACKEND_PORT)/api/v1/docs"
	@echo "  ReDoc: http://localhost:$(BACKEND_PORT)/api/v1/redoc"
	@echo ""
	@echo "$(YELLOW)Supabase:$(NC)"
	@echo "  Studio: http://127.0.0.1:54323"
	@echo "  API: http://127.0.0.1:54321"
	@echo "  Database: postgresql://postgres:postgres@127.0.0.1:54322/postgres"
