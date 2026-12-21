#!/bin/bash

# Sync a remote Supabase project to the local stack
# Usage: ./scripts/sync-remote-to-local.sh

set -e  # Stop on error

echo "🔄 Syncing the Remote Supabase Project to Local"
echo "=================================================="
echo ""

# Check that we are in the project directory
if [ ! -f "supabase/config.toml" ]; then
    echo "❌ Error: run this script from the project root"
    exit 1
fi

# Check that the Supabase CLI is installed
if ! command -v supabase &> /dev/null; then
    echo "❌ Error: Supabase CLI is not installed"
    echo "   Install with: npm install -g supabase"
    exit 1
fi

# Check that we are logged in
if ! supabase projects list &> /dev/null; then
    echo "⚠️  Warning: you do not appear to be logged in to the Supabase CLI"
    echo "   Run: supabase login"
    read -p "   Continue anyway? (y/N) " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        exit 1
    fi
fi

# Check that the project is linked
PROJECT_ID=$(grep "project_id" supabase/config.toml | cut -d '"' -f 2)
if [ -z "$PROJECT_ID" ]; then
    echo "❌ Error: project is not linked"
    echo "   Run: supabase link --project-ref <your-project-ref>"
    exit 1
fi

echo "✅ Project linked: $PROJECT_ID"
echo ""

# Step 1: Check migration status
echo "📋 Step 1: Checking migrations..."
echo ""

echo "Local migrations:"
supabase migration list --local || echo "   (no local migrations found)"
echo ""

echo "Remote migrations:"
supabase migration list --remote || echo "   (error listing remote migrations)"
echo ""

# Step 2: Pull migrations from the remote
echo "📥 Step 2: Pulling migrations from the remote..."
read -p "   Pull new migrations from the remote? (Y/n) " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Nn]$ ]]; then
    supabase db pull
    echo "✅ Migrations pulled"
else
    echo "⏭️  Skipping migration pull"
fi
echo ""

# Step 3: Check differences
echo "🔍 Step 3: Checking differences between local and remote..."
DIFF_OUTPUT=$(supabase db diff 2>&1 || true)
if [ -n "$DIFF_OUTPUT" ] && [ "$DIFF_OUTPUT" != "No schema differences found." ]; then
    echo "⚠️  Differences found:"
    echo "$DIFF_OUTPUT"
    echo ""
    echo "💾 Saving diff to schema_diff.sql..."
    supabase db diff > schema_diff.sql 2>&1 || true
    echo "✅ Diff saved to schema_diff.sql"
else
    echo "✅ No differences found"
fi
echo ""

# Step 4: Dump the remote schema
echo "💾 Step 4: Dumping the remote schema..."
read -p "   Dump the full schema? (Y/n) " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Nn]$ ]]; then
    echo "   Dumping (this can take a few seconds)..."
    supabase db dump --remote --schema-only -f supabase/remote_schema_dump.sql 2>&1 || {
        echo "⚠️  Error while dumping. Check that you are logged in and linked."
    }
    
    if [ -f "supabase/remote_schema_dump.sql" ]; then
        DUMP_SIZE=$(wc -l < supabase/remote_schema_dump.sql)
        echo "✅ Dump created: supabase/remote_schema_dump.sql ($DUMP_SIZE lines)"
        
        # Count policies, functions, triggers
        POLICIES=$(grep -c "CREATE POLICY" supabase/remote_schema_dump.sql 2>/dev/null || echo "0")
        FUNCTIONS=$(grep -c "CREATE FUNCTION" supabase/remote_schema_dump.sql 2>/dev/null || echo "0")
        TRIGGERS=$(grep -c "CREATE TRIGGER" supabase/remote_schema_dump.sql 2>/dev/null || echo "0")
        
        echo "   📊 Dump statistics:"
        echo "      - Policies RLS: $POLICIES"
        echo "      - Functions: $FUNCTIONS"
        echo "      - Triggers: $TRIGGERS"
    fi
else
    echo "⏭️  Skipping schema dump"
fi
echo ""

# Step 5: Check that local Supabase is running
echo "🐳 Step 5: Checking local Supabase..."
if docker ps | grep -q "supabase"; then
    echo "✅ Local Supabase is running"
else
    echo "⚠️  Local Supabase is not running"
    read -p "   Start local Supabase now? (Y/n) " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Nn]$ ]]; then
        echo "   Starting local Supabase..."
        supabase start
        echo "✅ Local Supabase started"
    fi
fi
echo ""

# Step 6: Apply migrations
echo "🚀 Step 6: Apply migrations to local..."
echo "   ⚠️  WARNING: This will reset the local database and delete all data!"
read -p "   Apply all migrations to local? (y/N) " -n 1 -r
echo
if [[ $REPLY =~ ^[Yy]$ ]]; then
    echo "   Resetting the local database and applying migrations..."
    supabase db reset --local
    echo "✅ Migrations applied"
else
    echo "⏭️  Skipping migration apply"
    echo "   You can apply them later with: supabase db reset --local"
fi
echo ""

# Step 7: Generate TypeScript types
echo "📝 Step 7: Generate TypeScript types..."
read -p "   Generate TypeScript types? (Y/n) " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Nn]$ ]]; then
    if docker ps | grep -q "supabase"; then
        echo "   Generating types..."
        supabase gen types typescript --local > frontend/integrations/supabase/types.ts
        echo "✅ Types generated in frontend/integrations/supabase/types.ts"
    else
        echo "⚠️  Local Supabase is not running. Cannot generate types."
    fi
else
    echo "⏭️  Skipping type generation"
fi
echo ""

# Summary
echo "=================================================="
echo "✅ Sync complete!"
echo ""
echo "📋 Next steps:"
echo "   1. Review schema_diff.sql (if it was created)"
echo "   2. Review supabase/remote_schema_dump.sql"
echo "   3. Check for policies/functions that need to be migrated"
echo "   4. If needed, create a manual migration:"
echo "      supabase migration new sync_missing_items"
echo ""


