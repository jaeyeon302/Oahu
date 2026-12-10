#!/bin/sh
# Local preview of exactly what GitHub Pages will publish: serves this repository on
# http://localhost:8000 (only this machine can reach it). Open your own .lnb files with the
# Open button; they are read by the browser and never leave the computer.
# Usage: sh tools/preview.sh [port]
PORT="${1:-8000}"
cd "$(dirname "$0")/.." || exit 1
echo "Oahu preview: http://localhost:$PORT/   (Ctrl+C to stop)"
exec python3 -m http.server "$PORT" --bind 127.0.0.1
