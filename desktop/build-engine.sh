#!/bin/sh
# Build the interface and freeze the Python engine into desktop/engine-dist/ledger-engine.
set -eu
cd "$(dirname "$0")/.."
npm --prefix frontend run build
# A venv keeps its programs in bin/ on a Mac and in Scripts/ on Windows.
if [ -d desktop/.build-venv/Scripts ]; then BIN=desktop/.build-venv/Scripts; else BIN=desktop/.build-venv/bin; fi
if [ ! -x "$BIN/python" ] && [ ! -x "$BIN/python.exe" ]; then
  # A standard CPython (Homebrew or python.org). Some standalone Python builds freeze
  # without a working OpenSSL, which breaks price updates in the bundle.
  PYTHON=${PYTHON:-$(command -v /opt/homebrew/opt/python@3.12/bin/python3.12 || command -v python3.12)}
  "$PYTHON" -m venv desktop/.build-venv
  if [ -d desktop/.build-venv/Scripts ]; then BIN=desktop/.build-venv/Scripts; else BIN=desktop/.build-venv/bin; fi
  "$BIN/python" -m pip install -q -r backend/requirements.txt pyinstaller==6.22.3
fi
find database/migrations -name __pycache__ -prune -exec rm -rf {} +
"$BIN/pyinstaller" --noconfirm --clean --log-level WARN \
  --distpath desktop/engine-dist --workpath desktop/.engine-build desktop/engine.spec
