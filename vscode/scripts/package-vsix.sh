#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VSCODE_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ROOT_DIR="$(cd "${VSCODE_DIR}/.." && pwd)"
APP_DIR="${ROOT_DIR}/app"
BIN_DIR="${VSCODE_DIR}/bin"

if ! command -v swift >/dev/null 2>&1; then
  echo "Error: swift toolchain is required to build SpellCheckerDaemon." >&2
  exit 1
fi

if [ ! -x "${VSCODE_DIR}/node_modules/.bin/vsce" ]; then
  echo "Error: @vscode/vsce is not installed. Run 'npm install' in ${VSCODE_DIR} first." >&2
  exit 1
fi

echo "Building native Swift daemon (release)..."
swift build -c release --package-path "${APP_DIR}"
SWIFT_BIN_DIR="$(swift build -c release --package-path "${APP_DIR}" --show-bin-path)"
DAEMON_BIN="${SWIFT_BIN_DIR}/SpellCheckerDaemon"

if [ ! -x "${DAEMON_BIN}" ]; then
  echo "Error: built daemon binary not found at ${DAEMON_BIN}" >&2
  exit 1
fi

mkdir -p "${BIN_DIR}"
cp "${DAEMON_BIN}" "${BIN_DIR}/SpellCheckerDaemon"
chmod +x "${BIN_DIR}/SpellCheckerDaemon"
echo "Bundled daemon binary at ${BIN_DIR}/SpellCheckerDaemon"

echo "Packaging VSIX..."
cd "${VSCODE_DIR}"
./node_modules/.bin/vsce package \
  --allow-missing-repository \
  --skip-license \
  "$@"
