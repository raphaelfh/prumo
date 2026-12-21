#!/bin/bash
# Full setup script for Prumo
# 
# Usage: ./scripts/setup.sh
#
# This script sets up the complete development environment:
# 1. Check prerequisites
# 2. Install frontend dependencies
# 3. Install backend dependencies
# 4. Configure .env files
# 5. Start local Supabase (optional)
#
# Does not depend on personal user configuration (.zshrc, etc.)

set -e

# Output colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Project root directory
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}  Prumo - Full Setup${NC}"
echo -e "${BLUE}========================================${NC}"
echo ""
echo -e "${YELLOW}📁 Project directory: ${PROJECT_ROOT}${NC}"
echo ""

# ============================================
# 1. Check prerequisites
# ============================================
echo -e "${BLUE}🔍 Checking prerequisites...${NC}"
echo ""

MISSING_DEPS=0

# Node.js
if ! command -v node &> /dev/null; then
    echo -e "${RED}❌ Node.js is not installed${NC}"
    echo -e "${YELLOW}   Install with: https://nodejs.org/ or use nvm${NC}"
    MISSING_DEPS=1
else
    NODE_VERSION=$(node --version)
    echo -e "${GREEN}✓ Node.js: ${NODE_VERSION}${NC}"
fi

# npm
if ! command -v npm &> /dev/null; then
    echo -e "${RED}❌ npm is not installed${NC}"
    MISSING_DEPS=1
else
    NPM_VERSION=$(npm --version)
    echo -e "${GREEN}✓ npm: ${NPM_VERSION}${NC}"
fi

# Python
if ! command -v python3 &> /dev/null && ! command -v python &> /dev/null; then
    echo -e "${RED}❌ Python is not installed${NC}"
    echo -e "${YELLOW}   Install Python 3.11+${NC}"
    MISSING_DEPS=1
else
    PYTHON_CMD=$(command -v python3 || command -v python)
    PYTHON_VERSION=$($PYTHON_CMD --version 2>&1)
    echo -e "${GREEN}✓ Python: ${PYTHON_VERSION}${NC}"
fi

# uv (recommended for the backend)
if ! command -v uv &> /dev/null; then
    echo -e "${YELLOW}⚠️  uv is not installed (recommended for the backend)${NC}"
    echo -e "${YELLOW}   Install with: curl -LsSf https://astral.sh/uv/install.sh | sh${NC}"
    echo -e "${YELLOW}   Or use pip as an alternative${NC}"
    USE_UV=0
else
    UV_VERSION=$(uv --version)
    echo -e "${GREEN}✓ uv: ${UV_VERSION}${NC}"
    USE_UV=1
fi

# Supabase CLI (optional)
if ! command -v supabase &> /dev/null; then
    echo -e "${YELLOW}⚠️  Supabase CLI is not installed (optional)${NC}"
    echo -e "${YELLOW}   Install with: brew install supabase/tap/supabase${NC}"
    USE_SUPABASE=0
else
    SUPABASE_VERSION=$(supabase --version 2>&1 | head -n1)
    echo -e "${GREEN}✓ Supabase CLI: ${SUPABASE_VERSION}${NC}"
    USE_SUPABASE=1
fi

# Docker (optional, for Supabase)
if ! command -v docker &> /dev/null; then
    echo -e "${YELLOW}⚠️  Docker is not installed (required for local Supabase)${NC}"
    USE_DOCKER=0
else
    DOCKER_VERSION=$(docker --version)
    echo -e "${GREEN}✓ Docker: ${DOCKER_VERSION}${NC}"
    USE_DOCKER=1
fi

if [ $MISSING_DEPS -eq 1 ]; then
    echo ""
    echo -e "${RED}❌ Some prerequisites are missing. Install them and run the script again.${NC}"
    exit 1
fi

echo ""
echo -e "${GREEN}✅ All essential prerequisites are installed${NC}"
echo ""

# ============================================
# 2. Install Frontend dependencies
# ============================================
echo -e "${BLUE}📦 Installing Frontend dependencies...${NC}"
cd "$PROJECT_ROOT"

if [ ! -f "package.json" ]; then
    echo -e "${RED}❌ package.json not found${NC}"
    exit 1
fi

if [ ! -d "node_modules" ]; then
    npm install
    echo -e "${GREEN}✓ Frontend dependencies installed${NC}"
else
    echo -e "${YELLOW}⚠️  node_modules already exists. Run 'npm install' manually if needed${NC}"
fi

echo ""

# ============================================
# 3. Install Backend dependencies
# ============================================
echo -e "${BLUE}📦 Installing Backend dependencies...${NC}"
cd "$PROJECT_ROOT/backend"

if [ ! -f "pyproject.toml" ]; then
    echo -e "${RED}❌ pyproject.toml not found${NC}"
    exit 1
fi

if [ $USE_UV -eq 1 ]; then
    echo -e "${YELLOW}   Using uv...${NC}"
    uv sync --extra dev
    echo -e "${GREEN}✓ Backend dependencies installed with uv${NC}"
else
    echo -e "${YELLOW}   Using pip...${NC}"
    if [ ! -d ".venv" ]; then
        python3 -m venv .venv
    fi
    source .venv/bin/activate
    pip install -e ".[dev]"
    echo -e "${GREEN}✓ Backend dependencies installed with pip${NC}"
fi

echo ""

# ============================================
# 4. Configure .env files
# ============================================
echo -e "${BLUE}⚙️  Configuring environment variables...${NC}"

# Frontend .env
cd "$PROJECT_ROOT"
if [ ! -f ".env" ] && [ -f ".env.example" ]; then
    cp .env.example .env
    echo -e "${GREEN}✓ .env created from .env.example${NC}"
    echo -e "${YELLOW}⚠️  Edit .env with your Supabase credentials${NC}"
elif [ -f ".env" ]; then
    echo -e "${GREEN}✓ .env already exists${NC}"
fi

# Backend .env
cd "$PROJECT_ROOT/backend"
if [ ! -f ".env" ] && [ -f ".env.example" ]; then
    cp .env.example .env
    echo -e "${GREEN}✓ backend/.env created from .env.example${NC}"
    echo -e "${YELLOW}⚠️  Edit backend/.env with your credentials${NC}"
elif [ -f ".env" ]; then
    echo -e "${GREEN}✓ backend/.env already exists${NC}"
fi

echo ""

# ============================================
# 5. Setup do Supabase (optional)
# ============================================
if [ $USE_SUPABASE -eq 1 ] && [ $USE_DOCKER -eq 1 ]; then
    echo -e "${BLUE}🗄️  Configuring local Supabase...${NC}"
    cd "$PROJECT_ROOT/supabase"
    
    if [ -f "config.toml" ]; then
        echo -e "${YELLOW}   Supabase is already configured${NC}"
        echo -e "${YELLOW}   To start: ${GREEN}make supabase${NC} or ${GREEN}supabase start${NC}"
    else
        echo -e "${YELLOW}   Supabase is not initialized${NC}"
        echo -e "${YELLOW}   To initialize: ${GREEN}supabase init${NC}"
    fi
    echo ""
fi

# ============================================
# Final summary
# ============================================
echo -e "${GREEN}========================================${NC}"
echo -e "${GREEN}  ✅ Setup complete!${NC}"
echo -e "${GREEN}========================================${NC}"
echo ""
echo -e "${BLUE}Next steps:${NC}"
echo ""
echo -e "  1. ${YELLOW}Set the environment variables:${NC}"
echo -e "     - Edit ${YELLOW}.env${NC} (frontend)"
echo -e "     - Edit ${YELLOW}backend/.env${NC} (backend)"
echo ""
echo -e "  2. ${YELLOW}Start the services:${NC}"
echo -e "     ${GREEN}make start${NC}          # Starts everything"
echo -e "     ${GREEN}make supabase${NC}      # Supabase only"
echo -e "     ${GREEN}make backend${NC}       # Backend only"
echo -e "     ${GREEN}make frontend${NC}      # Frontend only"
echo ""
echo -e "  3. ${YELLOW}Check the status:${NC}"
echo -e "     ${GREEN}make status${NC}        # Status of all services"
echo -e "     ${GREEN}make urls${NC}          # Important URLs"
echo ""
echo -e "  4. ${YELLOW}See all commands:${NC}"
echo -e "     ${GREEN}make help${NC}"
echo ""
