#!/bin/sh
# Run the DOM-free test suite with macOS's built-in JavaScriptCore (no Node.js needed).
# Usage: sh tests/run-jsc.sh
JSC=/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc
cd "$(dirname "$0")" && exec "$JSC" -m all.js
