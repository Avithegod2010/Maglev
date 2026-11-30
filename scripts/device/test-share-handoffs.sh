#!/usr/bin/env bash
# Replays the ways other apps hand a link to the share card, as each app really sends it, and checks what the card does.
# One row per known hand-off. When a report's "Copy details" shows a new shape, add it here as a row.
#
# Usage:
#   scripts/device/test-share-handoffs.sh [--serial SERIAL] [--package com.maglev|com.maglev.pr]
#
# Before running: Settings > "Add without asking" off, so a card row shows the card instead of adding a download.
# The script only starts the card and presses Back. It never taps Download, so nothing is added.
#
# Expected results:
#   link    the card is on screen and found the link (a file or page card)
#   nolink  the card is on screen saying "No link in what you shared", with Copy details: nothing usable was sent
#   closed  the card closed without showing anything; allowed only for a maglev:// route Maglev can't read
#
# Exit codes: 0 pass, 1 a row failed, 2 usage or adb problem.
set -euo pipefail

PKG="com.maglev"
SERIAL=""

while [ $# -gt 0 ]; do
  case "$1" in
    --serial) SERIAL="$2"; shift 2 ;;
    --package) PKG="$2"; shift 2 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

command -v adb >/dev/null 2>&1 || { echo "adb not found on PATH" >&2; exit 2; }
ADB=(adb)
[ -n "$SERIAL" ] && ADB=(adb -s "$SERIAL")
"${ADB[@]}" get-state >/dev/null 2>&1 || { echo "No device found (adb get-state failed)" >&2; exit 2; }

CARD="$PKG/com.maglev.engine.share.QuickShareActivity"
FAILED=0

# adb shell joins its arguments and the phone's shell splits them again at spaces, so "Get it here https://…" arrived
# as "Get". Every command goes to the phone as one string with each argument quoted.
on_phone() {
  "${ADB[@]}" shell "$(printf '%q ' "$@")"
}

card_on_screen() {
  "${ADB[@]}" shell dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity' | grep -q 'QuickShareActivity'
}

# row <name> <expected: link|nolink|closed> <am start arguments...>
row() {
  local name="$1" expect="$2"
  shift 2
  local since
  since="$(on_phone date '+%m-%d %H:%M:%S.000' | tr -d '\r')"
  on_phone am start -W -n "$CARD" "$@" >/dev/null 2>&1 || true
  sleep 2
  local log
  log="$("${ADB[@]}" logcat -d -T "$since" -s 'MaglevShare:*' 2>/dev/null | grep -v '^-' || true)"
  local got="closed"
  if card_on_screen; then
    # The card logs "No link in a hand-off" when it found nothing; otherwise it found the link.
    if echo "$log" | grep -q 'No link in a hand-off'; then got="nolink"; else got="link"; fi
  fi
  if [ "$got" = "$expect" ]; then
    echo "PASS  $name ($got)"
  else
    echo "FAIL  $name: expected $expect, got $got"
    [ -n "$log" ] && echo "$log" | tail -n 6 | sed 's/^/        /'
    FAILED=$((FAILED + 1))
  fi
  [ "$got" != "closed" ] && on_phone input keyevent KEYCODE_BACK
  sleep 1
}

APK_URL="https://github.com/Kaos599/Maglev/releases/download/v1.1.1/Maglev-v1.1.1-arm64-v8a.apk"

# Soul Browser (issues #162, #309): addressed to the card by name, no action, the link as data, a mime type.
row "Soul Browser, APK"            link -d "$APK_URL" -t application/vnd.android.package-archive
row "Soul Browser, octet-stream"   link -d "https://example.com/download?id=5" -t application/octet-stream
# Firefox and android-components browsers (issue #171): a typed BROWSABLE VIEW.
row "Firefox, typed VIEW"          link -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "https://example.com/file.zip" -t application/zip
# Kiwi and its forks (issue #89): a VIEW with no type, a file path.
row "Kiwi, untyped VIEW"           link -a android.intent.action.VIEW -d "https://example.com/files/file.rar"
# Chrome and most apps: Share as text.
row "Share, text"                  link -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "Get it here https://example.com/file.zip"
# Text-selection menu: Download with Maglev.
row "Text selection"               link -a android.intent.action.PROCESS_TEXT -t text/plain --es android.intent.extra.PROCESS_TEXT "https://example.com/file.zip"
# Nothing usable: the "No link" card with Copy details, never a silent close.
row "No action, no data"           nolink
# A maglev:// route Maglev can't read: the only hand-off allowed to close silently.
row "Unreadable maglev:// route"   closed -d "maglev://not-a-route"

if [ "$FAILED" -gt 0 ]; then
  echo "$FAILED row(s) failed"
  exit 1
fi
echo "every hand-off behaved"
