#!/usr/bin/env bash
# Reads feed.json from the beta release into <dir>/feed.json, for scripts/beta/plan.js.
#
#   bash scripts/beta/read-feed.sh <dir> [<file stem of this run>]
#
# plan.js treats "no feed" as "nothing to compare with": the RC pause and the versionCode check both pass. So this
# script leaves no feed only when there truly is none, and fails the run on anything else:
#   - no beta release (HTTP 404): no feed;
#   - the release has no files at all: no feed;
#   - the release has files but no feed.json: a run stopped after `gh release upload --clobber` deleted it. The
#     release may hold an RC, or a build with a higher versionCode than this run would pick. Fail, unless the
#     second argument is given and this run's own APKs are already there: then this is that run, re-run, and it
#     may finish what it started;
#   - any other error (network, rate limit, a failed download): fail, never guess.
# Needs GH_TOKEN and GH_REPO.

set -euo pipefail

DIR=${1:?usage: read-feed.sh <dir> [<file stem>]}
OWN_STEM=${2:-}
mkdir -p "$DIR"
rm -f "$DIR/feed.json"

if ! RELEASE=$(gh api "repos/$GH_REPO/releases/tags/beta" 2>"$DIR/error"); then
  if grep -q 'HTTP 404' "$DIR/error"; then
    echo "No beta release yet"
    exit 0
  fi
  cat "$DIR/error" >&2
  echo "::error::Could not read the beta release; not guessing what is on it"
  exit 1
fi

NAMES=$(jq -r '.assets[].name' <<<"$RELEASE")
if grep -qxF feed.json <<<"$NAMES"; then
  gh release download beta --pattern feed.json --dir "$DIR"
  test -s "$DIR/feed.json" || { echo "::error::feed.json on the beta release came down empty"; exit 1; }
  cat "$DIR/feed.json"
  exit 0
fi

if [ -z "$NAMES" ]; then
  echo "The beta release has no files yet"
  exit 0
fi

if [ -n "$OWN_STEM" ] && grep -q "^${OWN_STEM//./\\.}-.*\.apk$" <<<"$NAMES"; then
  echo "No feed.json, but this run's APKs are on the release: this is the run that stopped, re-run"
  exit 0
fi

echo "$NAMES"
echo "::error::The beta release has files but no feed.json: a run stopped part way through publishing. Re-run that run's failed jobs (Actions > Beta builds); it finishes what it started."
exit 1
