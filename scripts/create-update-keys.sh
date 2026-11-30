#!/usr/bin/env bash
# Creates Maglev's two update keys (ECDSA P-256) that sign every release's maglev-update.json:
#   - the main key: its private half goes into the MAGLEV_UPDATE_KEY secret of the `release-signing` environment;
#   - the backup key: its private half is kept OFFLINE only, never in GitHub. It signs if the main key is lost.
# Both public halves are filled into update/UpdateKeys.kt, which you then commit in a small PR into dev.
#
# Run it yourself in a normal Terminal (not through an AI assistant), once, from the repository root:
#
#   bash scripts/create-update-keys.sh
#
# It writes the two private keys, encrypted with one password, to ~/maglev-update-keys/ and prints that password
# ONCE. Put both files and the password in your password manager, copy the folder to an offline drive, keep the
# backup apart from the main key if you can, then delete the folder. See handbook/maintaining.md, "Update key".
set -euo pipefail

REPO="Kaos599/Maglev"
ENVIRONMENT="release-signing"
DIR="${HOME}/maglev-update-keys"
KEYS_KT="modules/maglev-engine/android/src/main/java/com/maglev/engine/update/UpdateKeys.kt"

[ -f "$KEYS_KT" ] || { echo "Run this from the repository root (no $KEYS_KT here)." >&2; exit 1; }
if ! grep -q "MAIN_SPKI_B64 = PLACEHOLDER" "$KEYS_KT" || ! grep -q "BACKUP_SPKI_B64 = PLACEHOLDER" "$KEYS_KT"; then
  echo "$KEYS_KT already pins keys. This script only makes the first pair; see maintaining.md to change one." >&2; exit 1
fi
[ -e "$DIR" ] && { echo "$DIR already exists. Move it away first; this script never overwrites a key." >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl not found." >&2; exit 1; }
command -v gh >/dev/null || { echo "gh not found." >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Run 'gh auth login' first." >&2; exit 1; }
gh api "repos/$REPO/environments/$ENVIRONMENT" >/dev/null 2>&1 \
  || { echo "The $ENVIRONMENT environment doesn't exist on $REPO." >&2; exit 1; }
if gh secret list --repo "$REPO" --env "$ENVIRONMENT" | cut -f1 | grep -qx MAGLEV_UPDATE_KEY; then
  echo "MAGLEV_UPDATE_KEY is already set on $ENVIRONMENT. This script never replaces it." >&2; exit 1
fi

umask 077
mkdir -p "$DIR"
# Plain keys live only in this temporary folder and are removed on exit, whatever happens.
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

openssl ecparam -name prime256v1 -genkey -noout -out "$TMP/main.pem"
openssl ecparam -name prime256v1 -genkey -noout -out "$TMP/backup.pem"

PASS="$(openssl rand -base64 32 | tr -d '/+=\n' | cut -c1-40)"
export PASS
for k in main backup; do
  openssl pkcs8 -topk8 -v2 aes-256-cbc -in "$TMP/$k.pem" -passout env:PASS -out "$DIR/maglev-update-$k.enc.pem"
done

pub() { openssl ec -in "$1" -pubout -outform DER 2>/dev/null | base64 | tr -d '\n'; }
MAIN_PUB="$(pub "$TMP/main.pem")"
BACKUP_PUB="$(pub "$TMP/backup.pem")"
[ "$MAIN_PUB" != "$BACKUP_PUB" ] || { echo "The two keys came out equal; something is wrong." >&2; exit 1; }

# The secret goes in through stdin, so it never appears in the process list or shell history.
gh secret set MAGLEV_UPDATE_KEY --repo "$REPO" --env "$ENVIRONMENT" < "$TMP/main.pem"

# Public keys only: safe to commit.
sed -i.bak \
  -e "s|MAIN_SPKI_B64 = PLACEHOLDER|MAIN_SPKI_B64 = \"$MAIN_PUB\"|" \
  -e "s|BACKUP_SPKI_B64 = PLACEHOLDER|BACKUP_SPKI_B64 = \"$BACKUP_PUB\"|" \
  "$KEYS_KT"
rm -f "$KEYS_KT.bak"

fp() { printf '%s' "$1" | base64 -d | shasum -a 256 | cut -c1-16; }

cat <<EOF

Done.
  - MAGLEV_UPDATE_KEY is set on the $ENVIRONMENT environment of $REPO (the main key).
  - $KEYS_KT now pins both public keys. Commit it in a small PR into dev:
      main   $(fp "$MAIN_PUB")
      backup $(fp "$BACKUP_PUB")

Save these in your password manager now (both files as attachments, plus the password):
  $DIR/maglev-update-main.enc.pem
  $DIR/maglev-update-backup.enc.pem
  Password: $PASS
Copy the folder to an offline drive too, then delete it from this computer:
  rm -rf "$DIR"

The backup key must never go into GitHub. It is only used if the main key is lost or leaks
(handbook/maintaining.md, "Update key"). To read a file back: openssl pkey -in <file> -passin pass:<password>
EOF
unset PASS
