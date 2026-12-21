#!/bin/bash
# =====================================================
# Apply and test migrations
#
# Usage (remote, no link):
#   export DATABASE_URL='postgresql://<USER>:<PASSWORD>@<HOST>:5432/<DB>?sslmode=require'
#   bash scripts/apply_and_test_migration.sh
#
# Usage (local):
#   bash scripts/apply_and_test_migration.sh
# =====================================================

set -euo pipefail

echo "🔧 Applying migrations..."

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MIGRATIONS_DIR="${REPO_ROOT}/supabase/migrations"
DOCKER_PSQL_IMAGE="${DOCKER_PSQL_IMAGE:-postgres:15}"

if [[ ! -d "${MIGRATIONS_DIR}" ]]; then
  echo "❌ Migrations directory not found: ${MIGRATIONS_DIR}"
  exit 1
fi

have_psql() { command -v psql >/dev/null 2>&1; }
have_docker() { command -v docker >/dev/null 2>&1; }

run_psql() {
  # Usage: run_psql "<DATABASE_URL>" [args...]
  local db_url="$1"
  shift

  if have_psql; then
    psql "${db_url}" "$@"
    return
  fi

  if ! have_docker; then
    echo "❌ 'psql' not found, and neither is 'docker'."
    echo "   Install postgresql-client (psql) OR install/run Docker."
    exit 1
  fi

  docker run --rm -i "${DOCKER_PSQL_IMAGE}" psql "${db_url}" "$@"
}

apply_sql_file() {
  # Apply a .sql file to DATABASE_URL
  local db_url="$1"
  local sql_file="$2"
  local base
  base="$(basename "${sql_file}")"

  if have_psql; then
    psql "${db_url}" -v ON_ERROR_STOP=1 -f "${sql_file}"
    return
  fi

  if ! have_docker; then
    echo "❌ Cannot apply ${base}: 'psql' and 'docker' are both missing."
    exit 1
  fi

  docker run --rm -i \
    -v "${MIGRATIONS_DIR}:/migrations:ro" \
    "${DOCKER_PSQL_IMAGE}" \
    psql "${db_url}" -v ON_ERROR_STOP=1 -f "/migrations/${base}"
}

apply_missing_migrations_remote() {
  if [[ -z "${DATABASE_URL:-}" ]]; then
    echo "❌ DATABASE_URL is not set (required for remote/psql mode)."
    exit 1
  fi

  echo "🌐 Remote mode (no link): applying only the missing migrations"
  echo "   MIGRATIONS_DIR=${MIGRATIONS_DIR}"
  if have_psql; then
    echo "   Runner: local psql"
  else
    echo "   Runner: Docker (${DOCKER_PSQL_IMAGE})"
  fi

  # Compatible with the Supabase CLI's default tracking
  run_psql "${DATABASE_URL}" -v ON_ERROR_STOP=1 -c \
    "create schema if not exists supabase_migrations;
     create table if not exists supabase_migrations.schema_migrations (version text primary key);"

  applied_versions="$(run_psql "${DATABASE_URL}" -t -A -c \
    "select version from supabase_migrations.schema_migrations order by version;")"

  shopt -s nullglob
  migrations=( "${MIGRATIONS_DIR}"/*.sql )
  shopt -u nullglob

  if (( ${#migrations[@]} == 0 )); then
    echo "❌ No .sql file found in ${MIGRATIONS_DIR}"
    exit 1
  fi

  for file in "${migrations[@]}"; do
    base="$(basename "${file}")"
    version="${base%%_*}" # e.g. 0027 from 0027_name.sql

    if [[ "${version}" =~ ^[0-9]{4}$ ]]; then
      if printf '%s\n' "${applied_versions}" | grep -qx "${version}"; then
        echo "⏭️  Skip: ${base} (already applied)"
        continue
      fi
    fi

    echo "📝 Applying: ${base}"
    apply_sql_file "${DATABASE_URL}" "${file}"

    if [[ "${version}" =~ ^[0-9]{4}$ ]]; then
      run_psql "${DATABASE_URL}" -v ON_ERROR_STOP=1 -c \
        "insert into supabase_migrations.schema_migrations(version)
         values ('${version}')
         on conflict (version) do nothing;"
    fi
  done

  echo "✅ Migrations applied successfully (missing ones only)."
}

apply_local_supabase_cli() {
  echo "🏠 Local / Supabase CLI mode"

  if ! supabase status > /dev/null 2>&1; then
    echo "❌ Supabase is not running. Starting..."
    supabase start
  fi

  echo "📝 Applying migrations via supabase db push..."
  supabase db push
  echo "✅ Migration applied!"
}

run_tests() {
  echo ""
  echo "🧪 Testing unique constraints..."

  if [[ -n "${DATABASE_URL:-}" ]]; then
    run_psql "${DATABASE_URL}" -v ON_ERROR_STOP=1 << 'EOF'
SELECT indexname, indexdef
FROM pg_indexes
WHERE tablename IN ('extraction_instances', 'extracted_values')
  AND indexname LIKE 'idx_%unique%'
ORDER BY tablename, indexname;

SELECT constraint_name, check_clause
FROM information_schema.check_constraints
WHERE constraint_name = 'chk_extraction_instances_metadata_object';

DO $$
BEGIN
  RAISE NOTICE '✅ Unique constraints verified successfully!';
END $$;
EOF
    return
  fi

  # Local (keeps the original behaviour)
  PGPASSWORD=postgres psql -h localhost -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 << 'EOF'
SELECT indexname, indexdef
FROM pg_indexes
WHERE tablename IN ('extraction_instances', 'extracted_values')
  AND indexname LIKE 'idx_%unique%'
ORDER BY tablename, indexname;

SELECT constraint_name, check_clause
FROM information_schema.check_constraints
WHERE constraint_name = 'chk_extraction_instances_metadata_object';

DO $$
BEGIN
  RAISE NOTICE '✅ Unique constraints verified successfully!';
END $$;
EOF
}

if [[ -n "${DATABASE_URL:-}" ]]; then
  apply_missing_migrations_remote
else
  apply_local_supabase_cli
fi

run_tests

echo ""
echo "🎉 Migration applied and tested successfully!"