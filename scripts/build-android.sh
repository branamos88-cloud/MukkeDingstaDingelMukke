#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
VERSION_NAME="${ANDROID_VERSION_NAME:-0.1.0}"
VERSION_CODE="${ANDROID_VERSION_CODE:-1}"
[[ "$VERSION_NAME" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][a-zA-Z0-9.-]+)?$ ]] || { echo 'ANDROID_VERSION_NAME ungültig.' >&2; exit 2; }
[[ "$VERSION_CODE" =~ ^[1-9][0-9]*$ ]] || { echo 'ANDROID_VERSION_CODE muss positiv sein.' >&2; exit 2; }

JAVA="${JAVA:-$(command -v java || true)}"
KEYTOOL="${KEYTOOL:-$(command -v keytool || true)}"
[[ -x "$JAVA" ]] || { echo 'Java 17+ fehlt. JAVA auf java und KEYTOOL auf das JDK-keytool setzen.' >&2; exit 2; }
[[ -x "$KEYTOOL" ]] || { echo 'keytool fehlt. KEYTOOL auf das Java-17+-keytool setzen.' >&2; exit 2; }
"$JAVA" -version 2>&1 | head -n 1

if [[ ! -x node_modules/.bin/esbuild ]]; then npm ci --no-audit --no-fund; fi
npm run android:assets
SDK="$ROOT/build/android-sdk"
python3 scripts/fetch-android-sdk.py "$SDK"
TOOLS="$SDK/build-tools"
AAPT2="$TOOLS/linux/bin/aapt2"
ALIGN="$TOOLS/linux/bin/zipalign"
D8="$TOOLS/d8.jar"
APKSIGNER="$TOOLS/apksigner.jar"
PLATFORM="$SDK/platforms/android-35/android.jar"
ECJ="$TOOLS/ecj.jar"
export LD_LIBRARY_PATH="$TOOLS/lib64${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
"$AAPT2" version >/dev/null
"$JAVA" -cp "$D8" com.android.tools.r8.D8 --version >/dev/null
"$JAVA" -jar "$APKSIGNER" version >/dev/null

BUILD="$ROOT/build/android"
mkdir -p "$BUILD/generated" "$BUILD/classes" "$BUILD/dex" "$BUILD/staging"
"$AAPT2" compile --dir android/res -o "$BUILD/resources.zip"
"$AAPT2" link -o "$BUILD/resources.apk" -I "$PLATFORM" --manifest android/AndroidManifest.xml \
  --java "$BUILD/generated" --min-sdk-version 29 --target-sdk-version 35 \
  --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" --auto-add-overlay "$BUILD/resources.zip"
"$JAVA" -Xmx1g -jar "$ECJ" -proc:none -source 8 -target 8 -encoding UTF-8 \
  -classpath "$PLATFORM" -d "$BUILD/classes" \
  android/src/io/github/branamos88cloud/mukkestudio/StudioActivity.java
"$JAVA" -Xmx1g -cp "$D8" com.android.tools.r8.D8 --min-api 29 --lib "$PLATFORM" \
  --output "$BUILD/dex" "$BUILD/classes/io/github/branamos88cloud/mukkestudio/StudioActivity.class"

python3 - "$BUILD" <<'PY'
import pathlib, sys, zipfile
root = pathlib.Path(sys.argv[1])
output = root / 'unaligned.apk'
assets = root / 'assets'
with zipfile.ZipFile(root / 'resources.apk') as packaged, zipfile.ZipFile(output, 'w') as apk:
    seen = set()
    for item in packaged.infolist():
        apk.writestr(item, packaged.read(item))
        seen.add(item.filename)
    for name, data in [
        ('classes.dex', (root / 'dex/classes.dex').read_bytes()),
        *((f'assets/{p.relative_to(assets).as_posix()}', p.read_bytes()) for p in sorted(assets.rglob('*')) if p.is_file()),
    ]:
        if name in seen:
            raise SystemExit(f'APK-Eintrag doppelt: {name}')
        apk.writestr(name, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
PY
"$ALIGN" -f 4 "$BUILD/unaligned.apk" "$BUILD/aligned.apk"

CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/mukke-studio"
KEYSTORE="${MUKKE_ANDROID_KEYSTORE:-$CONFIG/release.p12}"
ALIAS="${MUKKE_ANDROID_ALIAS:-mukke-studio}"
PASSFILE="$CONFIG/release.pass"
umask 077
if [[ -z "${MUKKE_ANDROID_STOREPASS:-}" ]]; then
  if [[ -f "$PASSFILE" ]]; then
    IFS= read -r MUKKE_ANDROID_STOREPASS < "$PASSFILE"
  elif [[ -z "${MUKKE_ANDROID_KEYSTORE:-}" && ! -e "$KEYSTORE" ]]; then
    mkdir -p "$CONFIG"
    python3 -c 'import secrets; print(secrets.token_urlsafe(36))' > "$PASSFILE"
    chmod 600 "$PASSFILE"
    IFS= read -r MUKKE_ANDROID_STOREPASS < "$PASSFILE"
  else
    echo 'MUKKE_ANDROID_STOREPASS erforderlich (Keystorepasswort nie ins Repository schreiben).' >&2
    exit 2
  fi
fi
export MUKKE_ANDROID_STOREPASS
export MUKKE_ANDROID_KEYPASS="${MUKKE_ANDROID_KEYPASS:-$MUKKE_ANDROID_STOREPASS}"
mkdir -p "$(dirname "$KEYSTORE")"
if [[ ! -e "$KEYSTORE" ]]; then
  "$KEYTOOL" -genkeypair -noprompt -storetype PKCS12 -keystore "$KEYSTORE" \
    -storepass:env MUKKE_ANDROID_STOREPASS -keypass:env MUKKE_ANDROID_KEYPASS \
    -alias "$ALIAS" -keyalg RSA -keysize 3072 -sigalg SHA256withRSA -validity 10000 \
    -dname 'CN=Mukke Studio, O=Mukke Studio, C=DE'
  chmod 600 "$KEYSTORE"
fi

APK="$BUILD/Mukke-Studio-v${VERSION_NAME}.apk"
"$JAVA" -Xmx512m -jar "$APKSIGNER" sign --ks "$KEYSTORE" --ks-key-alias "$ALIAS" \
  --ks-pass env:MUKKE_ANDROID_STOREPASS --key-pass env:MUKKE_ANDROID_KEYPASS \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true \
  --out "$APK" "$BUILD/aligned.apk"
"$JAVA" -jar "$APKSIGNER" verify --verbose --print-certs "$APK" > "$BUILD/apk-signature.txt"
cat "$BUILD/apk-signature.txt"
"$ALIGN" -c -v 4 "$APK"
"$AAPT2" dump badging "$APK" | grep -E "^(package:|application-label:|sdkVersion:|targetSdkVersion:)"
"$AAPT2" dump xmltree "$APK" --file AndroidManifest.xml > "$BUILD/manifest.txt"
if grep -E 'uses-permission|android\.permission\.' "$BUILD/manifest.txt"; then
  echo 'Die Offline-App darf keinerlei Android-Berechtigungen anfordern.' >&2; exit 1
fi
python3 - "$APK" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as apk:
    names = set(apk.namelist())
    required = {'AndroidManifest.xml', 'resources.arsc', 'classes.dex', 'assets/studio.html', 'assets/lamejs-1.2.7.js', 'res/mipmap-anydpi-v26/ic_launcher.xml'}
    missing = required - names
    if missing: raise SystemExit(f'APK unvollständig: {sorted(missing)}')
    page = apk.read('assets/studio.html').decode('utf-8')
    if 'Content-Security-Policy' not in page or "script-src 'sha256-" not in page:
        raise SystemExit('CSP oder geschützter Offline-Ursprung fehlt.')
    if 'src="/' in page or 'href="/' in page or "url('/" in page:
        raise SystemExit('Unerwarteter externer Dienst in der APK.')
PY
mkdir -p "$ROOT/release"
cp "$APK" "$ROOT/release/"
"$KEYTOOL" -exportcert -rfc -keystore "$KEYSTORE" -storepass:env MUKKE_ANDROID_STOREPASS \
  -alias "$ALIAS" -file "$ROOT/release/Mukke-Studio-signing-certificate.pem"
python3 - "$ROOT/release/Mukke-Studio-signing-certificate.pem" <<'PY'
import pathlib, sys
path = pathlib.Path(sys.argv[1])
path.write_bytes(path.read_bytes().replace(b"\r\n", b"\n"))
PY
fingerprint="$(sed -n 's/.*certificate SHA-256 digest: //p' "$BUILD/apk-signature.txt" | head -n 1)"
[[ "$fingerprint" =~ ^[a-f0-9]{64}$ ]] || { echo 'Signatur-Fingerabdruck fehlt.' >&2; exit 1; }
printf '%s  %s\n' "$fingerprint" 'Mukke-Studio-signing-certificate.pem' > "$ROOT/release/SIGNING-CERTIFICATE-SHA256.txt"
(cd "$ROOT/release" && sha256sum "$(basename "$APK")" > SHA256SUMS.txt)
chmod 644 "$APK" "$ROOT/release/"*
printf '\nAPK: %s\nRelease-Signaturschlüssel (privat, nicht im Repository): %s\n' "$ROOT/release/$(basename "$APK")" "$KEYSTORE"
printf 'Geprüfte Prüfsummen: %s/release/SHA256SUMS.txt\n' "$ROOT"
