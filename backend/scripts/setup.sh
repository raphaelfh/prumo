#!/bin/bash
# Setup script for the FastAPI backend
# 
# Usage: ./scripts/setup.sh
#
# The script will:
# 1. Create a virtual environment with uv
# 2. Install dependencies
# 3. Create a .env file if missing
# 4. Print start instructions

set -e

# Output colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}  Prumo Backend - Setup Script${NC}"
echo -e "${BLUE}========================================${NC}"
echo ""

# Change to the backend directory
cd "$(dirname "$0")/.."
BACKEND_DIR=$(pwd)

echo -e "${YELLOW}📁 Backend directory: ${BACKEND_DIR}${NC}"
echo ""

# Check that uv is installed
if ! command -v uv &> /dev/null; then
    echo -e "${RED}❌ uv is not installed.${NC}"
    echo -e "${YELLOW}Install with: curl -LsSf https://astral.sh/uv/install.sh | sh${NC}"
    exit 1
fi

echo -e "${GREEN}✓ uv found: $(uv --version)${NC}"

# Create the virtual environment
echo ""
echo -e "${YELLOW}🔧 Creating the virtual environment...${NC}"
uv venv

# Activate the virtual environment
echo -e "${YELLOW}🔧 Activating the virtual environment...${NC}"
source .venv/bin/activate

# Install dependencies
echo ""
echo -e "${YELLOW}📦 Installing dependencies...${NC}"
uv sync

# Install development dependencies
echo -e "${YELLOW}📦 Installing development dependencies...${NC}"
uv sync --extra dev

# Create .env if missing
if [ ! -f .env ]; then
    echo ""
    echo -e "${YELLOW}📄 Creating the .env file...${NC}"
    
    if [ -f .env.example ]; then
        cp .env.example .env
        echo -e "${GREEN}✓ .env created from .env.example${NC}"
    else
        cat > .env << 'EOF'
# Prumo Backend - Environment Variables
# Copy this file to .env and fill in the values

# App
DEBUG=true
PROJECT_NAME="Prumo API"
API_V1_PREFIX="/api/v1"

# CORS
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://localhost:8080,http://127.0.0.1:8080

# Supabase
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

# Database (PostgreSQL)
DATABASE_URL=postgresql://postgres:postgres@localhost:54322/postgres

# OpenAI
OPENAI_API_KEY=sk-...
# LLM_DEFAULT_MODEL — code default is gpt-5.6-luna; see app/core/config.py

# Rate Limiting
RATE_LIMIT_PER_MINUTE=60

# Logfire LLM observability (optional — fully inert when unset)
# LOGFIRE_TOKEN=
EOF
        echo -e "${GREEN}✓ .env created with default values${NC}"
    fi
    
    echo -e "${YELLOW}⚠️  IMPORTANT: Edit the .env file with your credentials${NC}"
else
    echo ""
    echo -e "${GREEN}✓ .env already exists${NC}"
fi

# Check lint
echo ""
echo -e "${YELLOW}🔍 Checking lint...${NC}"
if uv run ruff check . --fix 2>/dev/null; then
    echo -e "${GREEN}✓ Lint passed${NC}"
else
    echo -e "${YELLOW}⚠️  Some lint warnings${NC}"
fi

# Check types
echo ""
echo -e "${YELLOW}🔍 Checking types...${NC}"
if uv run mypy app --ignore-missing-imports 2>/dev/null; then
    echo -e "${GREEN}✓ Type check passed${NC}"
else
    echo -e "${YELLOW}⚠️  Some type warnings${NC}"
fi

echo ""
echo -e "${GREEN}========================================${NC}"
echo -e "${GREEN}  ✓ Setup complete!${NC}"
echo -e "${GREEN}========================================${NC}"
echo ""
echo -e "${BLUE}Next steps:${NC}"
echo ""
echo -e "  1. Edit the ${YELLOW}.env${NC} file with your credentials"
echo -e "     ${YELLOW}DATABASE_URL${NC} remote recommended (Supabase pooler):"
echo -e "     ${YELLOW}postgresql://postgres.<project_ref>:<db_password>@aws-1-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require${NC}"
echo -e "     ${YELLOW}Tip:${NC} avoid the db.<project_ref>.supabase.co host when you hit local DNS errors."
echo ""
echo -e "  2. Activate the virtual environment:"
echo -e "     ${YELLOW}source .venv/bin/activate${NC}"
echo ""
echo -e "  3. Start the development server:"
echo -e "     ${YELLOW}uvicorn app.main:app --reload${NC}"
echo ""
echo -e "  4. Open the documentation:"
echo -e "     ${YELLOW}http://localhost:8000/api/v1/docs${NC}"
echo ""
echo -e "  5. Run the tests:"
echo -e "     ${YELLOW}pytest${NC}"
echo ""
echo -e "  6. Apply migrations to the remote database (when applicable):"
echo -e "     ${YELLOW}uv run alembic upgrade head${NC}"
echo ""

