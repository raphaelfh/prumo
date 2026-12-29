#!/usr/bin/env bash
# Fail if any tracked Markdown doc under docs/ or in the repo root lacks the
# required frontmatter keys (status, last_reviewed, owner), carries a status
# value outside its layer's enum (see docs/README.md), or an owner that is not
# an @handle.
#
# Exclusions: node_modules, archives, test artefacts, and the root README.md
# (GitHub renders its frontmatter as a table above the project page).

set -euo pipefail

# Only files that should carry frontmatter: docs/**, root AGENTS.md and llms.txt.
in_scope() {
  git ls-files -z 'docs/*.md' AGENTS.md llms.txt \
    ':!:*node_modules*' ':!:*playwright-report*' ':!:*test-results*' ':!:*.pytest_cache*' \
    ':!:docs/superpowers/specs/archive*' ':!:docs/superpowers/plans/archive*' \
    ':!:docs/superpowers/quality-runs*'
}

# One awk pass over every file: a process per file and key took 7 s, and this
# runs in scripts/fitness/run_all.sh.
if ! in_scope | xargs -0 awk -v q="'" '
  function fail(msg) { print msg; bad = 1 }
  function finish(   i, allowed) {
    if (file == "" || !opened) return
    for (i = 1; i <= 3; i++) if (!(keys[i] in found)) fail("MISSING key " q keys[i] q ": " file)
    if (file ~ /^docs\/adr\//) allowed = "proposed accepted rejected deprecated superseded template"
    else if (file ~ /^docs\/superpowers\/(specs|plans)\//) allowed = "draft approved in_progress shipped superseded frozen"
    else allowed = "stable draft deprecated"
    if (found["status"] != "" && index(" " allowed " ", " " found["status"] " ") == 0)
      fail("BAD status " q found["status"] q " (layer allows: " allowed "): " file)
    if (found["owner"] != "" && found["owner"] !~ ("^" q "?@[A-Za-z0-9_-]+" q "?$"))
      fail("BAD owner " q found["owner"] q " (want an @handle): " file)
  }
  BEGIN { split("status last_reviewed owner", keys, " ") }
  FNR == 1 {
    finish()
    file = FILENAME; seen[file] = 1; split("", found); marks = 0
    opened = ($0 == "---")
    if (!opened) fail("MISSING frontmatter delimiter: " file)
  }
  $0 == "---" { marks++; next }
  opened && marks == 1 && match($0, /^(status|last_reviewed|owner):/) {
    key = substr($0, 1, RLENGTH - 1)
    if (key in found) next
    value = substr($0, RLENGTH + 1); sub(/^[[:space:]]*/, "", value)
    found[key] = value
  }
  END {
    finish()
    # An empty file has no first line, so nothing above saw it.
    for (i = 1; i < ARGC; i++) if (!(ARGV[i] in seen)) fail("MISSING frontmatter delimiter: " ARGV[i])
    exit bad
  }
'; then
  echo
  echo "Frontmatter check FAILED. See docs/adr/0001-use-madr.md (or docs/README.md) for the required format."
  exit 1
fi

echo "Frontmatter check passed for all tracked docs."
