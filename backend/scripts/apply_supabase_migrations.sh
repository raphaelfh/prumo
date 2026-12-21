#!/usr/bin/env bash
set -euo pipefail

# Apply the SQL migrations from supabase/migrations to the Postgres
# that DATABASE_URL points at.
#
# Usage:
#   DATABASE_URL=postgresql://... ./backend/scripts/apply_supabase_migrations.sh
#
# Requirements:
#   - psql installed
#   - DATABASE_URL set

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "ERROR: DATABASE_URL is not set"
  exit 1
fi

if ! command -v psql >/dev/null 2>&1; then
  echo "ERROR: psql not found. Install postgresql-client."
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
MIGRATIONS_DIR="${REPO_ROOT}/supabase/migrations"

if [[ ! -d "${MIGRATIONS_DIR}" ]]; then
  echo "ERROR: migrations directory not found: ${MIGRATIONS_DIR}"
  exit 1
fi

echo "Using DATABASE_URL=${DATABASE_URL}"
echo "Applying migrations from: ${MIGRATIONS_DIR}"

# Make sure the glob expands correctly (avoids iterating over the literal '*.sql')
shopt -s nullglob
migrations=("${MIGRATIONS_DIR}"/*.sql)
shopt -u nullglob

if (( ${#migrations[@]} == 0 )); then
  echo "ERROR: no .sql file found in ${MIGRATIONS_DIR}"
  exit 1
fi

# Important:
# - files are prefixed (0001_, 0002_, ...) so lexicographic ordering works.
# - ON_ERROR_STOP fails fast if any migration fails.
for file in "${migrations[@]}"; do
  echo "Applying: $(basename "${file}")"
  psql "${DATABASE_URL}" -v ON_ERROR_STOP=1 -f "${file}"
done

echo "Migrations applied successfully."
