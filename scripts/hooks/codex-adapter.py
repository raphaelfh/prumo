"""Adapt Codex command decisions and patch paths to the shared Claude hooks."""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def hook(script, payload):
    return subprocess.run(
        ["bash", ROOT / ".claude/hooks" / script],
        input=json.dumps(payload),
        text=True,
        stdout=subprocess.PIPE,
        env={**os.environ, "CLAUDE_PROJECT_DIR": str(ROOT)},
        check=True,
    ).stdout


def format_patch(cwd, patch):
    # Move headers replace the preceding update destination.
    paths = []
    for line in patch.splitlines():
        if match := re.fullmatch(r"\*\*\* (Add File|Update File|Move to): (.+)", line):
            if match[1] == "Move to" and paths:
                paths.pop()
            paths.append((cwd / match[2]).resolve())
    for path in dict.fromkeys(paths):
        if ROOT in path.parents and path.is_file():
            hook("post-edit-format.sh", {"tool_input": {"file_path": str(path)}})


def guard(event):
    if event["tool_name"] != "Bash":
        return "Direct database calls disabled. Use backend/alembic/versions/ for DDL."
    if not event["tool_input"]["command"]:
        return "Missing shell command."
    output = hook("bash-guard.sh", event)
    if output:
        # Codex continues on unsupported ask decisions. Require a manual action.
        decision = json.loads(output)["hookSpecificOutput"]
        if decision["permissionDecision"] != "allow":
            return decision["permissionDecisionReason"] or "Blocked by project guard."
    return None


if __name__ == "__main__":
    event = {}
    try:
        event = json.load(sys.stdin)
        if event["tool_name"] == "apply_patch":
            format_patch(Path(event["cwd"]), event["tool_input"]["command"])
            sys.exit(0)
        reason = guard(event)
    except (
        ValueError,
        KeyError,
        TypeError,
        OSError,
        subprocess.CalledProcessError,
    ) as error:
        print(error, file=sys.stderr)
        if isinstance(event, dict) and event.get("tool_name") == "apply_patch":
            sys.exit(1)
        reason = "Project hook failed. Check the hook log and dependencies."
    if reason:
        print(
            json.dumps(
                {
                    "hookSpecificOutput": {
                        "hookEventName": "PreToolUse",
                        "permissionDecision": "deny",
                        "permissionDecisionReason": reason,
                    }
                }
            )
        )
