#!/usr/bin/env bash
# Builds DualLink-GCS.apk without Gradle / Android Studio.
# Needs JDK 8+ and two packages from Google's Android repository:
#   build-tools_r30.0.3-linux.zip  and  platform-27_r03.zip
# unpacked into $SDK (default ~/android-sdk-min):
#   mkdir -p ~/android-sdk-min && cd ~/android-sdk-min
#   curl -LO https://dl.google.com/android/repository/build-tools_r30.0.3-linux.zip
#   curl -LO https://dl.google.com/android/repository/platform-27_r03.zip
#   unzip -q build-tools_r30.0.3-linux.zip && unzip -q platform-27_r03.zip
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SDK="${SDK:-$HOME/android-sdk-min}"
BT="" JAR=""
for d in "$SDK"/android-11 "$SDK"/build-tools/*; do [ -x "$d/aapt2" ] && { BT="$d"; break; }; done
for j in "$SDK"/android-8.1.0/android.jar "$SDK"/platforms/android-27/android.jar; do [ -f "$j" ] && { JAR="$j"; break; }; done
[ -x "$BT/aapt2" ] || { echo "aapt2 not found under $SDK"; exit 1; }
[ -f "$JAR" ] || { echo "android.jar (API 27) not found under $SDK"; exit 1; }
OUT="$HERE/build"
rm -rf "$OUT" && mkdir -p "$OUT/res" "$OUT/gen" "$OUT/classes" "$OUT/dex"

# icon
python3 "$HERE/make_icon.py" "$HERE/res/drawable/icon.png"

"$BT/aapt2" compile --dir "$HERE/res" -o "$OUT/res/res.zip"
"$BT/aapt2" link -o "$OUT/unsigned.apk" -I "$JAR" --manifest "$HERE/AndroidManifest.xml" \
    --java "$OUT/gen" "$OUT/res/res.zip" --min-sdk-version 21 --target-sdk-version 27
javac -source 8 -target 8 -encoding UTF-8 -bootclasspath "$JAR" -classpath "$JAR" -d "$OUT/classes" \
    $(find "$HERE/src" "$OUT/gen" -name '*.java') 2>&1 | grep -v "bootstrap class path" || true
"$BT/d8" --min-api 21 --lib "$JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
cp "$OUT/unsigned.apk" "$OUT/app.apk"
(cd "$OUT/dex" && zip -q -j "$OUT/app.apk" classes.dex)
"$BT/zipalign" -f 4 "$OUT/app.apk" "$OUT/aligned.apk"

KS="${KEYSTORE:-$HOME/.android/duallink.keystore}"
if [ ! -f "$KS" ]; then
  mkdir -p "$(dirname "$KS")"
  keytool -genkeypair -keystore "$KS" -storepass duallink -keypass duallink -alias duallink \
      -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=DualLink GCS" >/dev/null
fi
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:duallink --key-pass pass:duallink --out "$HERE/DualLink-GCS.apk" "$OUT/aligned.apk"
"$BT/apksigner" verify "$HERE/DualLink-GCS.apk"
ls -l "$HERE/DualLink-GCS.apk"
