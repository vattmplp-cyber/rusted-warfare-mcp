#!/usr/bin/env bash
# Build the probe extension JAR (Windows / Git Bash / JDK 17).
set -euo pipefail
ROOT="${RWPP_GAME_ROOT:-}"
if [[ -z "$ROOT" ]]; then
  echo "Set RWPP_GAME_ROOT to your RWPP game directory." >&2
  exit 1
fi
APP="$ROOT/app"
HERE="$(cd "$(dirname "$0")" && pwd)"
JAVAC="${JAVAC:-javac.exe}"
JAR="${JAR:-jar.exe}"
W() { cygpath -w "$1"; }

if [[ ! -d "$APP" ]]; then
  echo "RWPP app directory not found: $APP" >&2
  exit 1
fi
command -v "$JAVAC" >/dev/null 2>&1 || { echo "JDK 17 javac not found on PATH (or set JAVAC)." >&2; exit 1; }
command -v "$JAR" >/dev/null 2>&1 || { echo "JDK 17 jar not found on PATH (or set JAR)." >&2; exit 1; }
command -v cygpath >/dev/null 2>&1 || { echo "cygpath is required (run from Git Bash)." >&2; exit 1; }

API=$(ls "$APP"/rwpp-core-api-*.jar)
DESK=$(ls "$APP"/rwpp-core-desktop-*.jar)
KOTLIN=$(ls "$APP"/kotlin-stdlib-2.2*.jar | head -1)
KOIN=$(ls "$APP"/koin-core-jvm-*.jar | head -1)
APPDESK=$(ls "$APP"/rwpp-desktop-*.jar | head -1)
COROUTINES=$(ls "$APP"/kotlinx-coroutines-core-jvm-*.jar | head -1)
CP="$(W "$API");$(W "$DESK");$(W "$APPDESK");$(W "$KOTLIN");$(W "$KOIN");$(W "$COROUTINES")"

rm -rf "$HERE/build"
mkdir -p "$HERE/build"

"$JAVAC" -encoding UTF-8 --release 17 -cp "$CP" -d "$(W "$HERE/build")" "$(W "$HERE/src/probe/ProbeLauncher.java")"

cp "$HERE/info.toml" "$HERE/build/info.toml"
rm -f "$HERE/probe.jar"
"$JAR" --create --file "$(W "$HERE/probe.jar")" -C "$(W "$HERE/build")" .
echo "built: $HERE/probe.jar"
"$JAR" --list --file "$(W "$HERE/probe.jar")"
