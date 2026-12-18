#!/usr/bin/env bash
# Exercise the configured commands from a nested folder in a scratch checkout.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd -P)
. "$root/scripts/tests/lib/scratch-repo.sh"
scratch_mkdir codex-hooks
scratch_init "$SANDBOX"
mkdir -p "$SANDBOX"/{src,scripts/hooks,.claude/hooks}
cp "$root/scripts/hooks/codex-adapter.py" "$SANDBOX/scripts/hooks/"
cp "$root/.claude/hooks/bash-guard.sh" "$SANDBOX/.claude/hooks/"
cd "$SANDBOX/src"
cat > ../.claude/hooks/post-edit-format.sh <<'SPY'
jq -r '.tool_input.file_path' >> "$CLAUDE_PROJECT_DIR/formatted"
SPY
invoke() {
  local cmd
  cmd=$(jq -er --arg event "$1" --arg tool "$2" '
    .hooks[$event][] | select(.matcher as $m | $tool | test($m)) | .hooks[].command
  ' "$root/.codex/hooks.json")
  jq -cn --arg tool "$2" --arg c "$3" --arg d "$PWD" \
    '{tool_name:$tool,cwd:$d,tool_input:{command:$c}}' | sh -c "$cmd"
}
deny() {
  invoke PreToolUse "$1" "$2" | jq -e '.hookSpecificOutput.permissionDecision == "deny"' >/dev/null
}
safe=$(invoke PreToolUse Bash 'git status')
test -z "$safe"
deny Bash 'git push origin main'
deny Bash 'make db-fresh'
deny Bash ''
deny mcp__supabase__execute_sql ''
deny mcp__supabase__apply_migration ''
touch 'a b.ts' new.py
ln -s / ../outside
invoke PostToolUse apply_patch '*** Begin Patch
*** Add File: a b.ts
+foo
*** Update File: old.py
*** Move to: new.py
@@
-old
+new
*** Delete File: gone.py
*** Add File: ../../escape.ts
*** Update File: ../outside/tmp/escape.py
*** End Patch'
printf '%s\n' "$PWD/a b.ts" "$PWD/new.py" | diff - ../formatted
echo 'Codex hook contracts passed'
