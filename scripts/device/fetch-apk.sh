#!/usr/bin/env bash
# Downloads one APK from a CI run, fast: the unzipped arm64 artifact when the run has it (one ~50 MB file instead of
# a zip of four), fetched in parallel byte ranges because GitHub's artifact storage throttles a single connection.
# Older runs only have the `apks` zip; then the zip is fetched the same way and only the wanted APK is kept.
#
# Usage:
#   scripts/device/fetch-apk.sh --run RUN_ID [--out DIR] [--abi arm64-v8a] [--parts 8]
#   scripts/device/fetch-apk.sh --pr NUMBER  [...]   (newest successful CI run on the PR's head commit)
#
# Prints the APK's path last. Installing is left to you: adb install -r <path> keeps the app's data.
# Pull request and branch builds are com.maglev.pr ("Maglev PR"): they install next to the real app, never over it, so
# nothing has to be uninstalled. Builds of dev and main are com.maglev, signed with the release key. A pull request
# into main has no `apks`: main re-signs its build, so test the dev or main build instead.
# Needs gh (logged in) and curl. GH_TOKEN, when set, is used instead of `gh auth token`.
# Exit codes: 0 done, 1 download failed, 2 usage problem.
set -euo pipefail

REPO="Kaos599/Maglev"
RUN=""
PR=""
OUT="${TMPDIR:-/tmp}/maglev-apk"
ABI="arm64-v8a"
PARTS=8

while [ $# -gt 0 ]; do
  case "$1" in
    --run) RUN="$2"; shift 2 ;;
    --pr) PR="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --abi) ABI="$2"; shift 2 ;;
    --parts) PARTS="$2"; shift 2 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

command -v gh >/dev/null 2>&1 || { echo "gh not found on PATH" >&2; exit 2; }
command -v curl >/dev/null 2>&1 || { echo "curl not found on PATH" >&2; exit 2; }
TOKEN="${GH_TOKEN:-$(gh auth token)}"
export GH_TOKEN="$TOKEN"

if [ -z "$RUN" ] && [ -n "$PR" ]; then
  SHA=$(gh pr view "$PR" --repo "$REPO" --json headRefOid -q .headRefOid)
  RUN=$(gh run list --repo "$REPO" --workflow ci.yml --commit "$SHA" --status success --limit 1 \
    --json databaseId -q '.[0].databaseId // empty')
  [ -n "$RUN" ] || { echo "No successful CI run yet for PR #$PR ($SHA)" >&2; exit 1; }
fi
[ -n "$RUN" ] || { echo "Give --run RUN_ID or --pr NUMBER" >&2; exit 2; }

APK_NAME="app-${ABI}-release.apk"
mkdir -p "$OUT"
DEST="$OUT/${RUN}-${APK_NAME}"
if [ -s "$DEST" ]; then echo "$DEST"; exit 0; fi

ARTS=$(gh api "repos/$REPO/actions/runs/$RUN/artifacts?per_page=100" -q '.artifacts[] | "\(.id) \(.name)"')
ID=$(echo "$ARTS" | awk -v n="$APK_NAME" '$2 == n { print $1; exit }')
ZIPPED=0
if [ -z "$ID" ]; then
  ID=$(echo "$ARTS" | awk '$2 == "apks" { print $1; exit }')
  ZIPPED=1
  if [ -z "$ID" ]; then
    if echo "$ARTS" | awk '$2 == "apks-to-sign" { f = 1 } END { exit !f }'; then
      echo "Run $RUN is a pull request into main: its com.maglev build is test-signed and waits for main to re-sign it." >&2
      echo "It can't install over the real app. Test the build of dev or main instead." >&2
    else
      echo "Run $RUN has no $APK_NAME or apks artifact" >&2
    fi
    exit 1
  fi
  echo "Run $RUN has no unzipped $APK_NAME; fetching the apks zip instead" >&2
fi

# The API answers with a redirect to a short-lived storage URL; take it without following, so nothing downloads twice.
URL=$(curl -sS -o /dev/null -w '%{redirect_url}' -H "Authorization: Bearer $TOKEN" \
  "https://api.github.com/repos/$REPO/actions/artifacts/$ID/zip")
[ -n "$URL" ] || { echo "GitHub gave no download link for artifact $ID" >&2; exit 1; }

# Total size from a one-byte range: "Content-Range: bytes 0-0/<total>".
SIZE=$(curl -sS -r 0-0 -D - -o /dev/null "$URL" | awk -F/ 'tolower($0) ~ /^content-range:/ { gsub(/\r/, "", $2); print $2 }')
case "$SIZE" in ''|*[!0-9]*) echo "Couldn't read the file size from storage" >&2; exit 1 ;; esac

WORK=$(mktemp -d "$OUT/.part.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
CHUNK=$(( (SIZE + PARTS - 1) / PARTS ))
echo "Downloading $((SIZE / 1048576)) MB in $PARTS parts" >&2
pids=""
i=0
while [ $i -lt "$PARTS" ]; do
  from=$(( i * CHUNK ))
  to=$(( from + CHUNK - 1 ))
  [ $to -ge "$SIZE" ] && to=$(( SIZE - 1 ))
  if [ $from -lt "$SIZE" ]; then
    curl -sS --retry 3 -r "$from-$to" -o "$WORK/$(printf '%03d' $i)" "$URL" &
    pids="$pids $!"
  fi
  i=$(( i + 1 ))
done
for p in $pids; do wait "$p" || { echo "A part failed to download" >&2; exit 1; }; done

cat "$WORK"/[0-9][0-9][0-9] > "$WORK/all"
GOT=$(wc -c < "$WORK/all" | tr -d ' ')
[ "$GOT" = "$SIZE" ] || { echo "Downloaded $GOT bytes, expected $SIZE" >&2; exit 1; }

if [ "$ZIPPED" = 1 ]; then
  unzip -q -o -j "$WORK/all" "$APK_NAME" -d "$WORK/x" || { echo "$APK_NAME is not in the apks zip" >&2; exit 1; }
  mv "$WORK/x/$APK_NAME" "$DEST"
else
  mv "$WORK/all" "$DEST"
fi
# Which app this is, when the Android SDK is around to read it.
AAPT2=$(ls -d "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/build-tools/*/aapt2 2>/dev/null | sort -V | tail -n 1 || true)
if [ -n "$AAPT2" ]; then
  PKG=$("$AAPT2" dump packagename "$DEST" 2>/dev/null || true)
  case "$PKG" in
    com.maglev.pr) echo "Package com.maglev.pr (Maglev PR): installs next to the real app" >&2 ;;
    com.maglev) echo "Package com.maglev: replaces the installed Maglev and keeps its data" >&2 ;;
    ?*) echo "Package $PKG" >&2 ;;
  esac
fi
echo "$DEST"
