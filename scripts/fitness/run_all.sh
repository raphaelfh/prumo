#!/usr/bin/env bash
# =============================================================================
# run_all.sh — prumo architectural fitness function harness
# =============================================================================
# Composes every check under scripts/fitness/, aggregates exit codes, prints a
# one-line summary per check, and emits aggregated telemetry to stdout.
#
# Usage:
#   bash scripts/fitness/run_all.sh                      # whole repo
#   bash scripts/fitness/run_all.sh --scope "<glob>"     # narrowed scope
#   PRUMO_TELEMETRY_OUT=/tmp/t.jsonl bash scripts/fitness/run_all.sh
#
# Exit code: 0 if every check exit 0; 1 otherwise.
# =============================================================================
set -o pipefail   # do not enable -u (macOS bash 3.2 + empty arrays misbehave)
                  # do not enable -e (we want to aggregate failures, not bail)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
TELEMETRY_OUT="${PRUMO_TELEMETRY_OUT:-}"

# Optional scope passthrough — empty when absent.
# Use an array (not a string) to preserve the glob verbatim across the python
# subprocess boundary; unquoted ${str} would undergo pathname expansion.
SCOPE_ARGS=()
if [[ "${1:-}" == "--scope" && -n "${2:-}" ]]; then
  SCOPE_ARGS=(--scope "$2")
fi

cd "${REPO_ROOT}"

# Portable millisecond timestamp (macOS `date` lacks %3N).
_now_ms() { python3 -c 'import time;print(int(time.time()*1000))'; }
_utc_iso() { python3 -c 'import time;print(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))'; }

fail=0
results=()

run_check() {
  local label="$1"; shift
  local start_ts end_ts dur rc
  start_ts=$(_now_ms)
  "$@"
  rc=$?
  end_ts=$(_now_ms)
  dur=$((end_ts - start_ts))
  if [[ ${rc} -eq 0 ]]; then
    results+=("${label}: OK (${dur} ms)")
  else
    results+=("${label}: FAIL exit=${rc} (${dur} ms)")
    fail=1
  fi
  if [[ -n "${TELEMETRY_OUT}" ]]; then
    printf '{"ts":"%s","phase":"fitness","gate":"%s","duration_ms":%d,"exit_code":%d}\n' \
      "$(_utc_iso)" "${label}" "${dur}" "${rc}" >>"${TELEMETRY_OUT}"
  fi
}

echo "Running fitness checks from ${REPO_ROOT}..."
echo ""

run_check "check_migration_split.sh" \
  bash "${SCRIPT_DIR}/check_migration_split.sh"

run_check "check_legacy_concepts.py" \
  python3 "${SCRIPT_DIR}/check_legacy_concepts.py" "${SCOPE_ARGS[@]}"

run_check "check_glossary_sync.py" \
  python3 "${SCRIPT_DIR}/check_glossary_sync.py"

run_check "check_rls_coverage.py" \
  python3 "${SCRIPT_DIR}/check_rls_coverage.py"

run_check "check_api_response_envelope.py" \
  python3 "${SCRIPT_DIR}/check_api_response_envelope.py"

run_check "check_response_descriptions.py" \
  python3 "${SCRIPT_DIR}/check_response_descriptions.py"

run_check "check_layered_arch.py" \
  python3 "${SCRIPT_DIR}/check_layered_arch.py"

run_check "check_scope_guards.py" \
  python3 "${SCRIPT_DIR}/check_scope_guards.py"

run_check "check_react_query_keys.py" \
  python3 "${SCRIPT_DIR}/check_react_query_keys.py"

run_check "check_frontend_data_path.py" \
  python3 "${SCRIPT_DIR}/check_frontend_data_path.py"

run_check "check_file_size.py" \
  python3 "${SCRIPT_DIR}/check_file_size.py"

run_check "check_button_scale.py" \
  python3 "${SCRIPT_DIR}/check_button_scale.py"

run_check "check_ui_primitives.py" \
  python3 "${SCRIPT_DIR}/check_ui_primitives.py"

run_check "check_copy_keys.py" \
  python3 "${SCRIPT_DIR}/check_copy_keys.py"

run_check "check_diff_attribute_copy.py" \
  python3 "${SCRIPT_DIR}/check_diff_attribute_copy.py"

run_check "check_retired_symbols.py" \
  python3 "${SCRIPT_DIR}/check_retired_symbols.py"

run_check "check_protocol_boundary.py" \
  python3 "${SCRIPT_DIR}/check_protocol_boundary.py"

run_check "check_queue_calls.py" \
  python3 "${SCRIPT_DIR}/check_queue_calls.py"

# Here and not only in docs-ci, whose jobs do not block a merge.
run_check "check-frontmatter.sh" \
  bash "${REPO_ROOT}/scripts/docs/check-frontmatter.sh"

# The /ship-spec ceiling guard is a PreToolUse hook; its rules are the only
# thing standing between a dev-ceiling run and a promotion, so they are gated
# like any other fitness function. Deterministic, no network (~3 s).
run_check "test-bash-guard.sh" \
  bash "${REPO_ROOT}/.claude/hooks/tests/test-bash-guard.sh"

run_check "test-codex-hooks.sh" \
  bash "${REPO_ROOT}/.claude/hooks/tests/test-codex-hooks.sh"

# Thin Antigravity adapter bridging .agents/hooks.json to .claude/hooks/*.sh
# (camelCase protojson <-> snake_case JSON). Sandbox-isolated in $TMPDIR.
run_check "test-agy-adapter.sh" \
  bash "${REPO_ROOT}/.claude/hooks/tests/test-agy-adapter.sh"

# The Stop gate decides which sessions may end a turn during a run. Both hook
# tests sandbox themselves in $TMPDIR: this harness is what a run's Phase 4
# gate executes, so a check that reads live run state would fail *because* a
# run is in progress and no run could ever go green.
run_check "test-stop-gate.sh" \
  bash "${REPO_ROOT}/.claude/hooks/tests/test-stop-gate.sh"

# What a compacted session gets back about a live run: the state, and the
# ledger even when SDD keyed its workspace off a different basename.
run_check "test-reinject.sh" \
  bash "${REPO_ROOT}/.claude/hooks/tests/test-reinject.sh"

# The state machine that owns every run fact, and the hook that stops the model
# writing those facts by hand. Both sandbox in $TMPDIR — a test that read real
# run state would turn a live run's own gate red, which is exactly how the
# pipeline deadlocked itself on its first live run (#847).
run_check "test-ship.sh" \
  bash "${REPO_ROOT}/scripts/tests/test-ship.sh"

run_check "test-protect-run-state.sh" \
  bash "${REPO_ROOT}/.claude/hooks/tests/test-protect-run-state.sh"

# The sandboxed tests above must abort, leaving the caller's checkout
# untouched, when they cannot create their scratch repo: an empty $SANDBOX
# once committed onto the real branch and rm -rf'd the checkout.
run_check "test-scratch-guard.sh" \
  bash "${REPO_ROOT}/scripts/tests/test-scratch-guard.sh"

echo ""
echo "Summary:"
for line in "${results[@]}"; do
  echo "  ${line}"
done

if [[ ${fail} -ne 0 ]]; then
  echo ""
  echo "One or more fitness checks failed. See output above."
fi

exit ${fail}
