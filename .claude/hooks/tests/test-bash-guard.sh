#!/usr/bin/env bash
# Deterministic tests for .claude/hooks/bash-guard.sh: the /ship-spec ceiling
# guard and the incident-history rules. No network. Wired into
# scripts/fitness/run_all.sh so the guard cannot regress silently.
#
#   bash .claude/hooks/tests/test-bash-guard.sh
#
# Runs entirely inside a throwaway git repository in $TMPDIR, so the guard it
# exercises resolves its run-state directory there and never reads the real
# repo's. That isolation is load-bearing, not tidiness: this test runs inside
# `make quality-scan`, which is exactly what a /ship-spec run's Phase 4 gate
# executes. An earlier version asserted "no other live run state exists" and
# exited 2 otherwise, which deadlocked the pipeline against itself — the gate a
# run must pass went red *because that run was live*, so no run could ever
# reach a green gate, and every other session in the repo lost the gate too.
# Found by the first live eval run, 2026-09-07.
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
GUARD="$HERE/../bash-guard.sh"

# A sandbox repo: the guard derives its root from `git rev-parse
# --git-common-dir` in its own cwd, so running from here scopes it completely.
# scratch_mkdir yields a physical path: the guard compares orchestrator=
# against a git-derived root, and macOS /var vs /private/var would make every
# ownership check silently fail to match.
# shellcheck source=scripts/tests/lib/scratch-repo.sh
. "$HERE/../../../scripts/tests/lib/scratch-repo.sh"
scratch_mkdir guard-test
scratch_init "$SANDBOX"
sgit "$SANDBOX" -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
sgit "$SANDBOX" update-ref refs/remotes/origin/dev HEAD
cd "$SANDBOX" || exit 2

ROOT="$SANDBOX"
STATE_DIR="$ROOT/.superpowers/ship-spec/__guard_test__"
STATE="$STATE_DIR/state"
mkdir -p "$STATE_DIR"

pass=0
fail=0

decision() { # $1 = command  → prints allow | ask | deny
  local out
  # `cwd` is what the real harness sends, and it is how the guard decides which
  # run owns this session. Without it the guard falls back to
  # CLAUDE_PROJECT_DIR, which is inherited from the surrounding session and
  # points at the real repo rather than this sandbox.
  out=$(jq -cn --arg c "$1" --arg d "$ROOT" '{cwd:$d, tool_input:{command:$c}}' | bash "$GUARD")
  if [ -z "$out" ]; then
    echo allow
  else
    printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision'
  fi
}
expect() { # $1 = label, $2 = expected, $3 = command
  local got
  got=$(decision "$3")
  if [ "$got" = "$2" ]; then
    pass=$((pass + 1)); echo "ok   $1 → $got"
  else
    fail=$((fail + 1)); echo "FAIL $1 → got '$got', expected '$2'   [$3]"
  fi
}
set_state() { printf '%s\n' "$@" >"$STATE"; }
clear_state() { rm -f "$STATE"; }

DEV_SHA=$(sgit "$ROOT" rev-parse origin/dev)
PROMOTE='gh pr create --base main --head dev --title "Promote dev to main"'

echo "# incident-history rules"
expect "reset-db asks"                     ask   'make reset-db'
expect "db-setup asks"                     ask   'make db-setup'
expect "db-migrate-remote asks"            ask   'make db-migrate-remote'
expect "migrate-remote asks"               ask   'make migrate-remote'
expect "push dev:main denied"              deny  'git push origin dev:main'
expect "push main denied"                  deny  'git push -u origin main'
expect "push HEAD:main denied"             deny  'git push origin HEAD:main'
expect "push quoted main denied"           deny  'git push origin "main"'
expect "push main; denied"                 deny  'git push origin main;'
expect "push main&&echo denied"            deny  'git push origin main&&echo'
expect "bash -c push main denied"          deny  'bash -c "git push origin main"'
expect "force push to main is deny"        deny  'git push --force origin main'
expect "git -C path push main denied"      deny  'git -C /tmp/x push origin dev:main'
expect "force push elsewhere asks"         ask   'git push -f origin claude/x'
expect "force-with-lease asks"             ask   'git push --force-with-lease origin claude/x'
expect "rebase merge denied"               deny  'gh pr merge 12 --rebase'
expect "push feature branch allowed"       allow 'git push origin claude/feature-main-fix'
expect "squash merge to dev allowed"       allow 'gh pr merge 123 --auto --squash'
expect "pr create to dev allowed"          allow 'gh pr create --base dev --title x'

echo "# command chains: only the matching segment is judged"
expect "fetch main && push feature ok"     allow 'git fetch origin main && git push origin claude/x'
expect "rebase main && push feature ok"    allow 'git rebase main && git push origin claude/x'
expect "push feature && log main ok"       allow 'git push origin claude/x && git log main'
expect "push feature && push main denied"  deny  'git push origin claude/x && git push origin main'
expect "merge squash && merge rebase deny" deny  'gh pr merge 1 --squash && gh pr merge 2 --rebase'
expect "commit -m main && push ok"         allow 'git commit -m "fix main flow" && git push origin claude/x'
expect "PR body mentioning --base main ok" allow 'gh pr create --base dev --title t --body "--base main mentioned"'

echo "# ceiling: no active run → the human touch"
clear_state
expect "no run: promotion asks"            ask   "$PROMOTE"
expect "no run: promotion; asks"           ask   'gh pr create --base main;'

echo "# ceiling: dev"
set_state ceiling=dev phase=5
expect "dev: promotion denied"             deny  "$PROMOTE"
expect "dev: sh -c promotion denied"       deny  "sh -c 'gh pr create --head dev --base main'"
expect "dev: quoted base denied"           deny  'gh pr create --base "main" --head dev'
expect "dev: -Bmain denied"                deny  'gh pr create -Bmain --head dev'
expect "dev: merge --merge denied"         deny  'gh pr merge 456 --auto --merge'
expect "dev: merge -m denied"              deny  'gh pr merge 456 -m'
expect "dev: sh -c merge --merge denied"   deny  'sh -c "gh pr merge 12 --auto --merge"'
expect "dev: env-prefixed gh denied"       deny  'GH_TOKEN=x gh pr create --base main --head dev'
expect "dev: absolute gh path denied"      deny  '/opt/homebrew/bin/gh pr merge 3 --merge'
expect "dev: squash to dev still ok"       allow 'gh pr merge 123 --auto --squash'

# A ceiling binds the session driving the run, not the whole repository. The
# state is readable from every worktree by design; reading it is not owning it.
# Before this, one dev-ceiling run denied hand promotions everywhere, so the
# message said "this run cannot touch main" while the behaviour was "nobody
# may touch main". Reported by a peer session blocked mid-promotion.
echo "# ceiling: scoped to the run's orchestrator"
set_state ceiling=dev phase=5 "orchestrator=$ROOT"
expect "dev, owned by me: denied"          deny  "$PROMOTE"

set_state ceiling=dev phase=5 "orchestrator=/somewhere/else/worktree"
expect "dev, someone else's run: asks"     ask   "$PROMOTE"

# The prod path must survive the scoping untouched: promotion is the
# orchestrator's own Phase 6 and no seat promotes, so a --to prod run keeps its
# whole autonomous cycle. Evidence, not ownership, is what gates it.
set_state ceiling=prod phase=promote "preflight=GREEN@$DEV_SHA" "orchestrator=$ROOT"
expect "prod, owned by me, GREEN: allowed" allow "$PROMOTE"

set_state ceiling=prod phase=promote "preflight=GREEN@$DEV_SHA" "orchestrator=/somewhere/else"
expect "prod, someone else's run: asks"    ask   "$PROMOTE"

# A run with no orchestrator= (written before the field existed) still binds
# the main checkout, so the fallback cannot be used to slip a promotion past.
set_state ceiling=dev phase=5
expect "legacy state still binds root"     deny  "$PROMOTE"

echo "# ceiling: prod — evidence-gated"
set_state ceiling=prod phase=promote
expect "prod, no preflight: denied"        deny  "$PROMOTE"
set_state ceiling=prod phase=promote "preflight=RED@$DEV_SHA"
expect "prod, RED preflight: denied"       deny  "$PROMOTE"
set_state ceiling=prod phase=promote preflight=GREEN@0000000000000000000000000000000000000000
expect "prod, stale preflight: denied"     deny  "$PROMOTE"
set_state ceiling=prod phase=promote "preflight=GREEN@$DEV_SHA"
got=$(decision "$PROMOTE")
if [ "$got" = allow ] || [ "$got" = ask ]; then
  pass=$((pass + 1)); echo "ok   prod, fresh GREEN → $got (ask only when an upgrade() in the promoted range is destructive)"
else
  fail=$((fail + 1)); echo "FAIL prod, fresh GREEN → got '$got'"
fi
# `ship.sh phase promote` holds the evidence checks (a multi-slice spec's
# every-slice-landed rule lives only there), so promotion outside it is denied.
set_state ceiling=prod phase=ship "preflight=GREEN@$DEV_SHA"
expect "prod, GREEN but not in promote: denied" deny "$PROMOTE"
expect "prod, not in promote: merge --merge denied" deny 'gh pr merge 9 --merge'

echo "# terminal and malformed states do not count"
set_state ceiling=prod phase=done "preflight=GREEN@$DEV_SHA"
expect "done run: promotion asks"          ask   "$PROMOTE"
set_state ceiling=prod "phase=done " "preflight=GREEN@$DEV_SHA"
expect "done with trailing space: asks"    ask   "$PROMOTE"
set_state ceiling=dev phase=halted
expect "halted run: promotion asks"        ask   "$PROMOTE"

echo "# main-checkout branch switch guard"
expect "checkout branch in main asks"      ask   'git checkout -b feat/x'
expect "switch branch in main asks"        ask   'git switch dev'
expect "checkout -- file in main allowed"  allow 'git checkout -- README.md'
expect "explicit current checkout" ask 'git -C . switch dev'
expect "switch with separator" ask 'git switch -- dev'
mkdir "$SANDBOX/backend"
(ROOT="$SANDBOX/backend"; decision 'git switch dev') > "$SANDBOX/result"
if grep -qx ask "$SANDBOX/result"; then
  pass=$((pass+1))
else
  echo "FAIL nested checkout"; fail=$((fail+1))
fi
if printf 'invalid' | bash "$GUARD" 2>/dev/null; then
  echo "FAIL malformed command"; fail=$((fail+1))
else
  pass=$((pass+1))
fi
WT_DIR="$SANDBOX/linked"
sgit "$SANDBOX" worktree add --detach -q "$WT_DIR" HEAD || exit 1
expect "explicit linked checkout" allow "git -C $WT_DIR checkout feat/x"
expect "repeated -C returns to main" ask 'git -C linked -C .. switch dev'

got=$(jq -cn --arg d "$WT_DIR" '{cwd:$d, tool_input:{command:"git switch -c feat/x"}}' | bash "$GUARD")
if [ -z "$got" ]; then
  pass=$((pass + 1)); echo "ok   switch in worktree allowed → allow"
else
  fail=$((fail + 1)); echo "FAIL switch in worktree allowed → got '$got'"
fi

echo
echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
