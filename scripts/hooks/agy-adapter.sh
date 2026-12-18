#!/usr/bin/env bash
# Thin adapter bridging Antigravity lifecycle hooks (.agents/hooks.json,
# camelCase protojson) to Claude Code hook scripts (.claude/hooks/*.sh,
# snake_case JSON) without duplicating hook logic.
#
# Usage:
#   agy-adapter.sh <hook-script-name-or-path>        # translate stdin/stdout around hook
#   agy-adapter.sh --deny "<reason>"                 # emit PreToolUse deny protojson
#   agy-adapter.sh --deny-mcp-tool <name> "<reason>" # deny matching eager or lazy MCP tool
#
# Contract: Antigravity parses stdout strictly with protojson and fails open on
# error for user/workspace hooks. This adapter emits {} on malformed/empty stdin,
# maps Claude `ask` to AGY `force_ask` (so cached "Always Allow" cannot bypass
# destructive-op prompts), preserves child stderr for AGY logs, and emits only
# documented AGY protojson keys.
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "agy-adapter: jq is required" >&2
  exit 1
fi

read_single_json_object() {
  local raw
  raw="$(cat)"
  if [ -z "${raw//[[:space:]]/}" ]; then
    return 1
  fi
  printf '%s' "$raw" | jq -sc 'if length == 1 and (.[0] | type) == "object" then .[0] else empty end' 2>/dev/null
}

if [ "${1:-}" = "--deny" ]; then
  [ ! -t 0 ] && cat >/dev/null || true
  REASON="${2:-Tool call denied by workspace hook policy.}"
  jq -cn --arg r "$REASON" '{decision: "deny", reason: $r}'
  exit 0
fi

if [ "${1:-}" = "--deny-mcp-tool" ]; then
  TOOL_NAME="${2:-}"
  REASON="${3:-Tool call denied by workspace hook policy.}"
  if [ -z "$TOOL_NAME" ]; then
    echo "agy-adapter: --deny-mcp-tool requires a tool name" >&2
    exit 1
  fi
  OBJ="$(read_single_json_object)" || { echo '{}'; exit 0; }
  [ -z "$OBJ" ] && { echo '{}'; exit 0; }
  MATCH="$(printf '%s' "$OBJ" | jq -r --arg t "$TOOL_NAME" '
    (.toolCall | if type == "object" then . else {} end) as $tc
    | ($tc.name | if type == "string" then . else "" end) as $name
    | ($tc.args | if type == "object" then . else {} end) as $args
    | ([$args.ToolName, $args.toolName, $args.tool_name, $args.name
        | select(type == "string" and length > 0)] | first // "") as $lazy
    | if ($name | startswith("mcp_")) and ($name | endswith("_" + $t)) then "yes"
      elif $name == "call_mcp_tool" and $lazy == $t then "yes"
      else "no"
      end
  ' 2>/dev/null)" || MATCH="no"
  if [ "$MATCH" = "yes" ]; then
    jq -cn --arg r "$REASON" '{decision: "deny", reason: $r}'
  else
    echo '{}'
  fi
  exit 0
fi

TARGET_ARG="${1:-}"
if [ -z "$TARGET_ARG" ]; then
  echo "agy-adapter: missing hook script argument" >&2
  exit 1
fi

# Resolve symlinks on the adapter script itself so REPO_ROOT stays accurate.
SRC="${BASH_SOURCE[0]}"
while [ -L "$SRC" ]; do
  DIR="$(cd -P "$(dirname "$SRC")" && pwd -P)"
  SRC="$(readlink "$SRC")"
  [[ "$SRC" != /* ]] && SRC="$DIR/$SRC"
done
SCRIPT_DIR="$(cd -P "$(dirname "$SRC")" && pwd -P)"
REPO_ROOT="$(cd -P "$SCRIPT_DIR/../.." && pwd -P)"

if [[ "$TARGET_ARG" == */* ]]; then
  TARGET="$TARGET_ARG"
else
  TARGET="$REPO_ROOT/.claude/hooks/$TARGET_ARG"
fi

if [ ! -f "$TARGET" ]; then
  echo "agy-adapter: hook script not found: $TARGET" >&2
  exit 1
fi

OBJ="$(read_single_json_object)" || { echo '{}'; exit 0; }
[ -z "$OBJ" ] && { echo '{}'; exit 0; }

# Extract fields into a normalized JSON envelope (avoids IFS/whitespace splitting bugs).
PARSED="$(printf '%s' "$OBJ" | jq -c '
  (.toolCall | if type == "object" then . else {} end) as $tc
  | ($tc.args | if type == "object" then . else {} end) as $args
  | (if (.hookEventName | type) == "string" then .hookEventName else "" end) as $ev
  | (has("error") and .error != null and .error != false and .error != "" and .error != {}) as $has_err
  | ([$args.CommandLine, $args.commandLine, $args.command
      | select(type == "string" and length > 0)] | first // null) as $cmd
  | ([$args.Path, $args.path, $args.filePath, $args.file_path, $args.TargetFile
      | select(type == "string" and length > 0)] | first // null) as $fp
  | ([.cwd, (.workspacePaths | if type == "array" then .[0] else null end)
      | select(type == "string" and length > 0)] | first // null) as $cwd
  | {event: $ev, has_error: $has_err, cwd: $cwd, cmd: $cmd, fp: $fp}
' 2>/dev/null)" || { echo '{}'; exit 0; }

HOOK_EVENT="$(printf '%s' "$PARSED" | jq -r '.event')"
HAS_ERROR="$(printf '%s' "$PARSED" | jq -r '.has_error')"
RAW_CWD="$(printf '%s' "$PARSED" | jq -r '.cwd // empty')"

# AGY fires PostToolUse with `error` set when a tool fails; skip formatting.
if [ "$HOOK_EVENT" = "PostToolUse" ] && [ "$HAS_ERROR" = "true" ]; then
  echo '{}'
  exit 0
fi

# Canonicalize session cwd so symlink paths (e.g. macOS /var vs /private/var)
# match git-derived paths in bash-guard.sh, and resolve the checkout root for
# CLAUDE_PROJECT_DIR so post-edit-format.sh uses the active worktree's deps.
SESSION_CWD=""
PROJECT_DIR="$REPO_ROOT"
if [ -n "$RAW_CWD" ] && [ -d "$RAW_CWD" ]; then
  SESSION_CWD="$(cd -P "$RAW_CWD" 2>/dev/null && pwd -P)" || SESSION_CWD=""
fi
if [ -n "$SESSION_CWD" ]; then
  GIT_TOP="$(git -C "$SESSION_CWD" rev-parse --show-toplevel 2>/dev/null || true)"
  if [ -n "$GIT_TOP" ] && [ -d "$GIT_TOP" ]; then
    PROJECT_DIR="$(cd -P "$GIT_TOP" 2>/dev/null && pwd -P)" || PROJECT_DIR="$REPO_ROOT"
  fi
fi

CLAUDE_INPUT="$(printf '%s' "$PARSED" | jq -c --arg cwd "$SESSION_CWD" '
  (if ($cwd | length) > 0 then $cwd else .cwd end) as $eff_cwd
  | (if (.fp != null) and (.fp | startswith("/") | not) and ($eff_cwd != null) and ($eff_cwd | length) > 0
     then "\($eff_cwd)/\(.fp)"
     else .fp
     end) as $eff_fp
  | (if ($eff_cwd != null) and ($eff_cwd | length) > 0 then {cwd: $eff_cwd} else {} end)
    + {tool_input: (
        (if .cmd != null then {command: .cmd} else {} end)
        + (if $eff_fp != null then {file_path: $eff_fp} else {} end)
      )}
' 2>/dev/null)" || { echo '{}'; exit 0; }

# Run the hook in SESSION_CWD (when valid) so git rev-parse in bash-guard.sh
# inspects the session's checkout rather than .agents/. Command substitution
# captures stdout only; child stderr stays on stderr for AGY's hook log.
HOOK_RC=0
if [ -n "$SESSION_CWD" ]; then
  HOOK_OUT="$(cd "$SESSION_CWD" && printf '%s' "$CLAUDE_INPUT" | CLAUDE_PROJECT_DIR="$PROJECT_DIR" bash "$TARGET")" || HOOK_RC=$?
else
  HOOK_OUT="$(printf '%s' "$CLAUDE_INPUT" | CLAUDE_PROJECT_DIR="$PROJECT_DIR" bash "$TARGET")" || HOOK_RC=$?
fi

if [ "$HOOK_RC" -ne 0 ]; then
  exit "$HOOK_RC"
fi

if [ -z "${HOOK_OUT//[[:space:]]/}" ]; then
  echo '{}'
  exit 0
fi

# Only PreToolUse (or unspecified event) accepts decision/reason protojson keys.
# PostToolUse/SessionStart/PreInvocation/PostInvocation/Stop use distinct schemas.
if [ -n "$HOOK_EVENT" ] && [ "$HOOK_EVENT" != "PreToolUse" ]; then
  echo '{}'
  exit 0
fi

# Translate single-document Claude Code hookSpecificOutput to strict AGY protojson.
# Map `ask` -> `force_ask` so cached "Always Allow" cannot bypass destructive prompts.
AGY_OUT="$(printf '%s' "$HOOK_OUT" | jq -sc '
  if length != 1 or (.[0] | type) != "object" then {}
  else
    (.[0].hookSpecificOutput | if type == "object" then . else {} end) as $h
    | ($h.permissionDecision | if type == "string" then . else "" end) as $raw_d
    | (if $raw_d == "ask" then "force_ask" else $raw_d end) as $d
    | ($h.permissionDecisionReason | if type == "string" then . else "" end) as $r
    | if ($d == "allow" or $d == "deny" or $d == "ask" or $d == "force_ask") then
        (if ($r | length) > 0 then {decision: $d, reason: $r} else {decision: $d} end)
      else
        {}
      end
  end
' 2>/dev/null)" || AGY_OUT="{}"

if [ -n "$AGY_OUT" ]; then
  printf '%s\n' "$AGY_OUT"
else
  echo '{}'
fi
exit 0
