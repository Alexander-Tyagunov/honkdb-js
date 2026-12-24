#!/bin/sh
# Runs all checks of this repository. Give it the program lobster:
#
#   sh scripts/check.sh ../LobsterDB/target/release/lobster
#
# It uses the programs node and tsc of the PATH. The variable TSC can name another compiler. The
# script installs nothing and downloads nothing. A tool that is missing is a failure, and the other
# checks still run.
set -u

if [ $# -ne 1 ] || [ ! -x "$1" ]; then
  echo "Use: sh scripts/check.sh <the program lobster>" >&2
  exit 2
fi
LOBSTER_BIN=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
export LOBSTER_BIN
cd "$(dirname "$0")/.." || exit 2
failed=""

echo "== syntax"
for file in src/*.js tests/*.js examples/*.js; do
  node --check "$file" || failed="$failed $file"
done

TSC=${TSC:-$(command -v tsc)}
if [ -z "$TSC" ]; then
  echo "MISSING: tsc, the TypeScript compiler. The types are not checked." >&2
  failed="$failed types(no-tsc)"
  unset TSC
else
  export TSC
fi

# One file at a time, because each file starts programs of its own.
echo "== tests, with the types, the package, secrets, examples and the contract"
node --test --test-concurrency=1 "tests/*.test.js" || failed="$failed tests"

if [ -n "$failed" ]; then
  echo "FAILED:$failed" >&2
  exit 1
fi
echo "All checks passed."
