#!/usr/bin/env bash
# Creates Maglev Beta's two keys and stores them in the `beta-signing` environment of the repository:
#   - the beta APK signing key (signs com.maglev.beta only; never the release key), and
#   - the beta update key (ECDSA P-256, signs feed.json on the `beta` release; never the stable update key).
# Run it yourself in a normal Terminal (not through an AI assistant), once, after creating the environment
# (handbook/maintaining.md, "Beta builds"):
#
#   bash scripts/create-beta-key.sh
#
# Losing the beta key costs testers only their beta data (they uninstall Maglev Beta and install it again), but
# keep both files and the password in your password manager anyway.
set -euo pipefail

OUT="${HOME}/maglev-beta.jks"
UPDATE_KEY="${HOME}/maglev-beta-update.pem"
ALIAS="maglev-beta"
REPO="Kaos599/Maglev"
ENVIRONMENT="beta-signing"

for f in "$OUT" "$UPDATE_KEY"; do
  if [ -e "$f" ]; then echo "$f already exists. Move it away first; this script never overwrites a key." >&2; exit 1; fi
done
command -v keytool >/dev/null || { echo "keytool not found (install a JDK)." >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl not found." >&2; exit 1; }
command -v gh >/dev/null || { echo "gh not found." >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Run 'gh auth login' first." >&2; exit 1; }
gh api "repos/$REPO/environments/$ENVIRONMENT" >/dev/null 2>&1 \
  || { echo "Create the $ENVIRONMENT environment first (Settings > Environments)." >&2; exit 1; }

PASS="$(openssl rand -base64 32 | tr -d '/+=\n' | cut -c1-40)"
export PASS

keytool -genkeypair -v \
  -keystore "$OUT" -storetype PKCS12 \
  -alias "$ALIAS" -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=Maglev Beta, O=Maglev" \
  -storepass:env PASS -keypass:env PASS >/dev/null 2>&1
chmod 600 "$OUT"

(umask 077; openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$UPDATE_KEY")

# Secrets go in through stdin, so they never appear in the process list or shell history.
base64 -i "$OUT" | tr -d '\n' | gh secret set MAGLEV_BETA_KEYSTORE_B64 --repo "$REPO" --env "$ENVIRONMENT"
printf '%s' "$PASS"  | gh secret set MAGLEV_BETA_KEYSTORE_PASSWORD --repo "$REPO" --env "$ENVIRONMENT"
printf '%s' "$PASS"  | gh secret set MAGLEV_BETA_KEY_PASSWORD --repo "$REPO" --env "$ENVIRONMENT"
printf '%s' "$ALIAS" | gh secret set MAGLEV_BETA_KEY_ALIAS --repo "$REPO" --env "$ENVIRONMENT"
gh secret set MAGLEV_BETA_UPDATE_KEY_PEM --repo "$REPO" --env "$ENVIRONMENT" < "$UPDATE_KEY"

# The certificate digest apksigner prints ("certificate SHA-256 digest"), lowercase hex without colons.
SHA=$(keytool -exportcert -keystore "$OUT" -alias "$ALIAS" -storepass:env PASS | shasum -a 256 | cut -d' ' -f1)
gh variable set MAGLEV_BETA_CERT_SHA256 --repo "$REPO" --env "$ENVIRONMENT" --body "$SHA"
PUB=$(openssl pkey -in "$UPDATE_KEY" -pubout)

cat <<EOF

Done. Five secrets and one variable are set on the $ENVIRONMENT environment of $REPO.

Save these in your password manager now (one secure note, plus both files as attachments):
  Keystore file    : $OUT
  Alias            : $ALIAS
  Password         : $PASS
  Update key file  : $UPDATE_KEY

Beta certificate SHA-256 (goes in the README's beta section and every beta release's notes):
  $SHA

Beta update public key (Maglev Beta's updater will pin it):
$PUB
EOF
