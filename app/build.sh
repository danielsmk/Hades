#!/bin/bash
# Build Hades v0.29 fără Gradle: aapt2 → javac → d8 → zipalign → apksigner.
# Rulează pe PC-ul lui Lord (SDK în ~/Android/Sdk, JDK 17 în ~/.local/opt/jdk17).
set -euo pipefail
cd "$(dirname "$0")"

SDK="$HOME/Android/Sdk"
BT="$SDK/build-tools/35.0.0"
ANDROID_JAR="$SDK/platforms/android-36/android.jar"
export JAVA_HOME="$HOME/.local/opt/jdk17"
export PATH="$JAVA_HOME/bin:$PATH"

rm -rf build
mkdir -p build/classes build/gen build/dex

echo "== aapt2 compile/link =="
"$BT/aapt2" compile --dir res -o build/res.zip
"$BT/aapt2" link -o build/hades-unsigned.apk -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml --java build/gen build/res.zip

echo "== javac =="
find src build/gen -name '*.java' > build/sources.txt
javac -cp "$ANDROID_JAR" -d build/classes @build/sources.txt

echo "== d8 =="
find build/classes -name '*.class' > build/classes.txt
"$BT/d8" --lib "$ANDROID_JAR" --min-api 26 --output build/dex @build/classes.txt

echo "== adaugă classes.dex =="
python3 - <<'PY'
import zipfile
with zipfile.ZipFile("build/hades-unsigned.apk", "a", zipfile.ZIP_STORED) as z:
    z.write("build/dex/classes.dex", "classes.dex")
PY

echo "== verifică și adaugă runtime-ul PRoot/Alpine =="
python3 scripts/prepare_proot_shell_assets.py --check
python3 scripts/package_proot_shell_assets.py build/hades-unsigned.apk

echo "== zipalign + semnare =="
"$BT/zipalign" -f -p 4 build/hades-unsigned.apk build/hades-aligned.apk
if [ ! -f hades-debug.keystore ]; then
  keytool -genkeypair -keystore hades-debug.keystore -alias hades \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass android -keypass android -dname "CN=Hades, O=Lord, C=DE"
fi
"$BT/apksigner" sign --ks hades-debug.keystore \
  --ks-pass pass:android --key-pass pass:android \
  --out hades-v0.29.apk build/hades-aligned.apk

echo "== verificare =="
"$BT/apksigner" verify --verbose hades-v0.29.apk
"$BT/aapt2" dump badging hades-v0.29.apk | head -8
ls -lh hades-v0.29.apk
