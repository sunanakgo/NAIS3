#!/usr/bin/env bash
set -euo pipefail

mode="${1:?Expected release or preview}"
unsigned="${2:?Missing unsigned APK}"
if [[ "$mode" != release && "$mode" != preview ]]; then
  echo "::error::Expected release or preview."
  exit 1
fi
version="$(node --print "require('./package.json').version")"
name="NAIS3-${version}-android-beta"
umask 077
key_dir="$(mktemp -d "${RUNNER_TEMP}/signing.XXXXXXXX")"
keystore="$key_dir/release.jks"
trap 'rm -f "$keystore"; rmdir "$key_dir"' EXIT

if [[ "$mode" == preview && -z "${ANDROID_KEYSTORE_BASE64:-}" ]]; then
  # A one-off key makes the preview installable but cannot sign an update.
  name="${name}-testkey"
  ANDROID_KEYSTORE_PASSWORD="$(openssl rand -hex 24)"
  export ANDROID_KEYSTORE_PASSWORD
  export ANDROID_KEY_PASSWORD="$ANDROID_KEYSTORE_PASSWORD"
  export ANDROID_KEY_ALIAS=nais3-test
  keytool -genkeypair -keystore "$keystore" -storetype PKCS12 \
    -storepass:env ANDROID_KEYSTORE_PASSWORD -keypass:env ANDROID_KEY_PASSWORD \
    -alias "$ANDROID_KEY_ALIAS" -keyalg RSA -keysize 3072 -validity 365 \
    -dname "CN=NAIS3 test build" -noprompt
else
  if [[ -z "${ANDROID_KEYSTORE_BASE64:-}" || -z "${ANDROID_KEYSTORE_PASSWORD:-}" ||
        -z "${ANDROID_KEY_ALIAS:-}" ]]; then
    echo "::error::Set ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD and ANDROID_KEY_ALIAS as described in RELEASING.md."
    exit 1
  fi
  printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 --decode > "$keystore"
  # PKCS12 keystores normally share the store and key password.
  export ANDROID_KEY_PASSWORD="${ANDROID_KEY_PASSWORD:-$ANDROID_KEYSTORE_PASSWORD}"
fi

build_tools="$(printf '%s\n' "${ANDROID_HOME}"/build-tools/* | sort -V | tail -n 1)"
mkdir -p dist
"$build_tools/zipalign" -p -f 4 "$unsigned" "${RUNNER_TEMP}/aligned.apk"
"$build_tools/apksigner" sign \
  --ks "$keystore" \
  --ks-key-alias "$ANDROID_KEY_ALIAS" \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD \
  --key-pass env:ANDROID_KEY_PASSWORD \
  --out "dist/${name}.apk" \
  "${RUNNER_TEMP}/aligned.apk"
"$build_tools/apksigner" verify --print-certs "dist/${name}.apk"
echo "artifact-name=${name}" >> "$GITHUB_OUTPUT"
