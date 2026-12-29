#!/usr/bin/env bash
# Deterministic tests for scripts/hooks/agy-adapter.sh and .agents/hooks.json.
# No network. Runs against a throwaway git repository in $TMPDIR so bash-guard.sh
# never reads the real repo's .superpowers/ship-spec run state.
#
#   bash .claude/hooks/tests/test-agy-adapter.sh
set -uo pipefail

HERE="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -P "$HERE/../../.." && pwd -P)"
ADAPTER="$REPO_ROOT/scripts/hooks/agy-adapter.sh"
HOOKS_JSON="$REPO_ROOT/.agents/hooks.json"

# shellcheck source=scripts/tests/lib/scratch-repo.sh
. "$REPO_ROOT/scripts/tests/lib/scratch-repo.sh"
scratch_mkdir agy-adapter-test
scratch_init "$SANDBOX"
sgit "$SANDBOX" -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
sgit "$SANDBOX" update-ref refs/remotes/origin/dev HEAD

pass=0
fail=0

ok() {
  local label="$1" got="$2" want="$3"
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1)); echo "ok   $label → $got"
  else
    fail=$((fail + 1)); echo "FAIL $label → got '$got', expected '$want'"
  fi
}

# Assert output is a single valid JSON object whose keys are a subset of allowed keys.
# Rejects empty output and multi-document NDJSON.
check_strict_keys() {
  local label="$1" json="$2" allowed_csv="$3"
  local bad
  bad="$(printf '%s' "$json" | jq -sr --arg csv "$allowed_csv" '
    if length != 1 then "BAD_COUNT:\(length)"
    elif (.[0] | type) != "object" then "NOT_OBJECT"
    else
      ($csv | split(",") | map(select(length > 0))) as $ok
      | [.[0] | keys[] | select(. as $k | ($ok | index($k)) == null)]
      | join(",")
    end
  ' 2>/dev/null || echo "INVALID_JSON")"
  ok "$label (strict keys)" "$bad" ""
}

# Invoke from $REPO_ROOT/.agents (matching Antigravity runtime cwd) with stdin
# cwd pointing at $SANDBOX to verify the adapter switches to session cwd.
run_pre_cmd() {
  local cmd="$1" cwd="${2:-$SANDBOX}"
  (cd "$REPO_ROOT/.agents" && jq -cn --arg c "$cmd" --arg d "$cwd" '{
    hookEventName: "PreToolUse",
    cwd: $d,
    toolCall: {id: "toolu_01", name: "run_command", args: {CommandLine: $c}}
  }' | bash "$ADAPTER" bash-guard.sh)
}

decision_of() {
  printf '%s' "$1" | jq -sr 'if length == 1 then (.[0].decision // "noop") else "INVALID_JSON" end' 2>/dev/null || echo "INVALID_JSON"
}

echo "# hooks.json structure"
ok "hooks.json is valid JSON" "$(jq -e 'type == "object"' "$HOOKS_JSON" >/dev/null 2>&1 && echo yes || echo no)" "yes"
ok "hooks.json adapter path resolves from .agents/" "$([ -x "$REPO_ROOT/.agents/../scripts/hooks/agy-adapter.sh" ] && echo yes || echo no)" "yes"

echo "# bash-guard.sh via adapter (invoked from .agents/)"
out="$(run_pre_cmd 'git status')"
ok "safe command → noop" "$(decision_of "$out")" "noop"
check_strict_keys "safe command" "$out" "decision,reason"

out="$(run_pre_cmd 'git push origin main')"
ok "git push origin main → deny" "$(decision_of "$out")" "deny"
check_strict_keys "git push origin main" "$out" "decision,reason"

out="$(run_pre_cmd 'gh pr merge 42 --rebase')"
ok "gh pr merge --rebase → deny" "$(decision_of "$out")" "deny"
check_strict_keys "gh pr merge --rebase" "$out" "decision,reason"

out="$(run_pre_cmd 'bash -c "git push origin main"')"
ok "bash -c push main → deny" "$(decision_of "$out")" "deny"
check_strict_keys "bash -c push main" "$out" "decision,reason"

echo "# ask -> force_ask mapping"
out="$(run_pre_cmd 'git push -f origin feat/x')"
ok "force push feature → force_ask" "$(decision_of "$out")" "force_ask"
check_strict_keys "force push feature" "$out" "decision,reason"

out="$(run_pre_cmd 'make reset-db')"
ok "make reset-db → force_ask" "$(decision_of "$out")" "force_ask"

out="$(run_pre_cmd 'supabase db push')"
ok "supabase db push → force_ask" "$(decision_of "$out")" "force_ask"

echo "# promotion ceiling & symlinked cwd isolation"
out="$(run_pre_cmd 'gh pr create --base main --head dev')"
ok "no run state: promotion → force_ask" "$(decision_of "$out")" "force_ask"

mkdir -p "$SANDBOX/.superpowers/ship-spec/demo"
printf 'ceiling=dev\nphase=build\norchestrator=%s\n' "$SANDBOX" >"$SANDBOX/.superpowers/ship-spec/demo/state"
out="$(run_pre_cmd 'gh pr create --base main --head dev')"
ok "dev ceiling in sandbox → deny" "$(decision_of "$out")" "deny"

out="$(run_pre_cmd 'gh pr merge 10 --merge')"
ok "dev ceiling merge --merge → deny" "$(decision_of "$out")" "deny"

# Symlinked cwd must canonicalize to physical $SANDBOX so orchestrator= matches.
SYM_CWD="$(dirname "$SANDBOX")/agy-sym-cwd-$$"
ln -s "$SANDBOX" "$SYM_CWD"
trap 'rm -rf "$SANDBOX" "$SYM_CWD"' EXIT
out="$(run_pre_cmd 'gh pr create --base main --head dev' "$SYM_CWD")"
ok "symlinked cwd matches orchestrator= → deny" "$(decision_of "$out")" "deny"
rm -rf "$SANDBOX/.superpowers"

echo "# execute hooks.json commands directly from .agents/"
bash_cmd="$(jq -r '.["bash-guard"].PreToolUse[0].hooks[0].command' "$HOOKS_JSON")"
out="$(cd "$REPO_ROOT/.agents" && jq -cn --arg d "$SANDBOX" '{hookEventName:"PreToolUse",cwd:$d,toolCall:{name:"run_command",args:{CommandLine:"git push origin main"}}}' | sh -c "$bash_cmd")"
ok "hooks.json bash-guard command denies push main" "$(decision_of "$out")" "deny"

sql_cmd="$(jq -r '.["deny-mcp-execute-sql"].PreToolUse[0].hooks[0].command' "$HOOKS_JSON")"
for tool in mcp_supabase_execute_sql mcp__supabase__execute_sql call_mcp_tool; do
  out="$(cd "$REPO_ROOT/.agents" && jq -cn --arg name "$tool" '{toolCall:{name:$name,args:{ToolName:"execute_sql"}}}' | sh -c "$sql_cmd")"
  ok "$tool SQL blocked" "$(decision_of "$out")" deny
done

echo "# --deny and --deny-mcp-tool (eager & lazy MCP tools)"
# The adapter drains its stdin: an open one inherited from the caller would hang here.
out="$(bash "$ADAPTER" --deny 'Use Alembic migrations under backend/alembic/versions/.' </dev/null)"
ok "--deny → deny" "$(decision_of "$out")" "deny"
check_strict_keys "--deny" "$out" "decision,reason"
ok "--deny reason mentions Alembic" "$(printf '%s' "$out" | jq -r '.reason | contains("Alembic")')" "true"

deny_cmd="$(jq -r '.["deny-mcp-apply-migration"].PreToolUse[0].hooks[0].command' "$HOOKS_JSON")"

out="$(cd "$REPO_ROOT/.agents" && jq -cn '{hookEventName:"PreToolUse",toolCall:{name:"mcp_supabase_apply_migration",args:{}}}' | sh -c "$deny_cmd")"
ok "eager mcp_supabase_apply_migration → deny" "$(decision_of "$out")" "deny"
check_strict_keys "eager mcp_supabase_apply_migration" "$out" "decision,reason"

out="$(cd "$REPO_ROOT/.agents" && jq -cn '{hookEventName:"PreToolUse",toolCall:{name:"mcp__supabase__apply_migration",args:{}}}' | sh -c "$deny_cmd")"
ok "double-underscore mcp__supabase__apply_migration → deny" "$(decision_of "$out")" "deny"

out="$(cd "$REPO_ROOT/.agents" && jq -cn '{hookEventName:"PreToolUse",toolCall:{name:"call_mcp_tool",args:{ServerName:"supabase",ToolName:"apply_migration"}}}' | sh -c "$deny_cmd")"
ok "lazy call_mcp_tool apply_migration → deny" "$(decision_of "$out")" "deny"
check_strict_keys "lazy call_mcp_tool apply_migration" "$out" "decision,reason"

out="$(cd "$REPO_ROOT/.agents" && jq -cn '{hookEventName:"PreToolUse",toolCall:{name:"call_mcp_tool",args:{ServerName:"supabase",ToolName:"list_tables"}}}' | sh -c "$deny_cmd")"
ok "lazy call_mcp_tool list_tables → noop" "$(decision_of "$out")" "noop"
check_strict_keys "lazy call_mcp_tool list_tables" "$out" "decision,reason"

out="$(cd "$REPO_ROOT/.agents" && jq -cn '{hookEventName:"PreToolUse",toolCall:{name:"mcp_supabase_list_tables",args:{}}}' | sh -c "$deny_cmd")"
ok "eager mcp_supabase_list_tables → noop" "$(decision_of "$out")" "noop"

echo "# post-edit-format.sh & path extraction"
fmt_cmd="$(jq -r '.["post-edit-format"].PostToolUse[0].hooks[0].command' "$HOOKS_JSON")"
out="$(cd "$REPO_ROOT/.agents" && jq -cn --arg d "$SANDBOX" '{
  hookEventName: "PostToolUse",
  cwd: $d,
  toolCall: {id: "toolu_02", name: "edit_file", args: {Path: "/nonexistent/file.py"}}
}' | sh -c "$fmt_cmd")"
rc=$?
ok "missing file exits 0" "$rc" "0"
ok "missing file → {}" "$out" "{}"
check_strict_keys "missing file" "$out" "overwriteResult"

SPY="$SANDBOX/spy-hook.sh"
SPY_LOG="$SANDBOX/spy.log"
SPY_ENV="$SANDBOX/spy.env"
cat >"$SPY" <<EOF
#!/usr/bin/env bash
cat >"$SPY_LOG"
printf 'CLAUDE_PROJECT_DIR=%s\nPWD=%s\n' "\${CLAUDE_PROJECT_DIR:-}" "\$(pwd -P)" >"$SPY_ENV"
EOF
chmod +x "$SPY"

out="$(cd "$REPO_ROOT/.agents" && jq -cn --arg d "$SANDBOX" '{
  hookEventName: "PostToolUse",
  cwd: $d,
  toolCall: {id: "toolu_03", name: "edit_file", args: {Path: "/tmp/example.py"}}
}' | bash "$ADAPTER" "$SPY")"
ok ".py path extracted" "$(jq -r '.tool_input.file_path' "$SPY_LOG")" "/tmp/example.py"
ok ".py cwd forwarded" "$(jq -r '.cwd' "$SPY_LOG")" "$SANDBOX"
ok "CLAUDE_PROJECT_DIR tracks session repo root" "$(sed -n 's/^CLAUDE_PROJECT_DIR=//p' "$SPY_ENV")" "$SANDBOX"
ok "hook process PWD tracks session cwd" "$(sed -n 's/^PWD=//p' "$SPY_ENV")" "$SANDBOX"
ok ".py output is {}" "$out" "{}"

out="$(jq -cn --arg d "$SANDBOX" '{
  hookEventName: "PostToolUse",
  workspacePaths: [$d],
  toolCall: {id: "toolu_04", name: "write_file", args: {TargetFile: "frontend/app.ts"}}
}' | bash "$ADAPTER" "$SPY")"
ok "TargetFile + workspacePaths[0] resolved" "$(jq -r '.tool_input.file_path' "$SPY_LOG")" "$SANDBOX/frontend/app.ts"

# PostToolUse with string or boolean error skips invoking underlying hook.
rm -f "$SPY_LOG"
out="$(jq -cn --arg d "$SANDBOX" '{
  hookEventName: "PostToolUse",
  cwd: $d,
  error: "exit status 1",
  toolCall: {id: "toolu_05", name: "edit_file", args: {Path: "/tmp/example.py"}}
}' | bash "$ADAPTER" "$SPY")"
ok "PostToolUse string error skips hook" "$([ -f "$SPY_LOG" ] && echo ran || echo skipped)" "skipped"
ok "PostToolUse string error → {}" "$out" "{}"

rm -f "$SPY_LOG"
out="$(jq -cn --arg d "$SANDBOX" '{
  hookEventName: "PostToolUse",
  cwd: $d,
  error: true,
  toolCall: {id: "toolu_06", name: "edit_file", args: {Path: "/tmp/example.py"}}
}' | bash "$ADAPTER" "$SPY")"
ok "PostToolUse boolean error skips hook" "$([ -f "$SPY_LOG" ] && echo ran || echo skipped)" "skipped"

echo "# regression: IFS leading-tab collapse"
# Empty hookEventName + error:"PostToolUse" must NOT collapse into HOOK_EVENT=PostToolUse.
out="$(jq -cn --arg d "$SANDBOX" '{
  hookEventName: "",
  error: "PostToolUse",
  cwd: $d,
  toolCall: {name: "run_command", args: {CommandLine: "git push origin main"}}
}' | bash "$ADAPTER" bash-guard.sh)"
ok "empty hookEventName + error:PostToolUse still denies" "$(decision_of "$out")" "deny"

echo "# strict protojson, NDJSON, stderr isolation & event allowlist"
NOISY="$SANDBOX/noisy-hook.sh"
cat >"$NOISY" <<'EOF'
#!/usr/bin/env bash
echo "stderr noise preserved on stderr" >&2
echo '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"bad","extraKey":123},"snake_case":true}'
EOF
chmod +x "$NOISY"

STDERR_LOG="$SANDBOX/stderr.log"
out="$(jq -cn '{hookEventName:"PreToolUse",toolCall:{name:"run_command",args:{CommandLine:"x"}}}' | bash "$ADAPTER" "$NOISY" 2>"$STDERR_LOG")"
ok "noisy hook strips extra keys from stdout" "$(decision_of "$out")" "deny"
check_strict_keys "noisy hook" "$out" "decision,reason"
ok "noisy hook preserves stderr separately" "$(grep -q 'stderr noise preserved' "$STDERR_LOG" && echo yes || echo no)" "yes"

# Non-PreToolUse events suppress decision even if underlying hook printed one.
for ev in PostToolUse Stop SessionStart PreInvocation PostInvocation; do
  out="$(jq -cn --arg e "$ev" '{hookEventName:$e,toolCall:{name:"x",args:{}}}' | bash "$ADAPTER" "$NOISY" 2>/dev/null)"
  ok "$ev suppresses decision" "$out" "{}"
done

# NDJSON hook stdout is rejected -> {}.
NDJSON_HOOK="$SANDBOX/ndjson-hook.sh"
cat >"$NDJSON_HOOK" <<'EOF'
#!/usr/bin/env bash
printf '{"hookSpecificOutput":{"permissionDecision":"deny"}}\n{"hookSpecificOutput":{"permissionDecision":"allow"}}\n'
EOF
chmod +x "$NDJSON_HOOK"
out="$(jq -cn '{hookEventName:"PreToolUse",toolCall:{name:"run_command",args:{CommandLine:"x"}}}' | bash "$ADAPTER" "$NDJSON_HOOK")"
ok "NDJSON hook stdout → {}" "$out" "{}"
check_strict_keys "NDJSON hook stdout" "$out" "decision,reason"

# Non-zero exit from child hook propagates (so AGY logs failure and fails open).
FAIL_HOOK="$SANDBOX/fail-hook.sh"
cat >"$FAIL_HOOK" <<'EOF'
#!/usr/bin/env bash
echo "boom" >&2
exit 7
EOF
chmod +x "$FAIL_HOOK"
out="$(jq -cn '{hookEventName:"PreToolUse",toolCall:{name:"run_command",args:{CommandLine:"x"}}}' | bash "$ADAPTER" "$FAIL_HOOK" 2>/dev/null)"
rc=$?
ok "child hook failure propagates exit code" "$rc" "7"
ok "child hook failure emits no stdout" "$out" ""

echo "# symlinked adapter resolves REPO_ROOT"
SYM_ADAPTER="$SANDBOX/agy-adapter-link.sh"
ln -s "$ADAPTER" "$SYM_ADAPTER"
out="$(jq -cn --arg d "$SANDBOX" '{hookEventName:"PreToolUse",cwd:$d,toolCall:{name:"run_command",args:{CommandLine:"git push origin main"}}}' | bash "$SYM_ADAPTER" bash-guard.sh)"
ok "symlinked adapter denies push main" "$(decision_of "$out")" "deny"

echo "# malformed, empty, and NDJSON stdin"
for case_pair in "empty:" "whitespace:   " "invalid_json:not json" "array:[]" "null:null" "empty_obj:{}"; do
  lbl="${case_pair%%:*}"
  payload="${case_pair#*:}"
  out="$(printf '%s' "$payload" | bash "$ADAPTER" bash-guard.sh)"
  rc=$?
  ok "malformed stdin ($lbl) exits 0" "$rc" "0"
  ok "malformed stdin ($lbl) → {}" "$out" "{}"
done

out="$(printf '{"hookEventName":"PreToolUse"}\n{"hookEventName":"PreToolUse"}\n' | bash "$ADAPTER" bash-guard.sh)"
rc=$?
ok "NDJSON stdin exits 0" "$rc" "0"
ok "NDJSON stdin → {}" "$out" "{}"

echo
echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
