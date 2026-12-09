#!/usr/bin/env bash
# The acceptance checklist, in one command.
#
#   tools/check.sh            syntax, every physics suite, generated-page freshness
#   tools/check.sh --browser  also drive the built page in a headless browser: onboarding,
#                             the pull, the tap that breaks it, and the golden frames
#
# Nothing here reaches the network. Node comes from PATH; esbuild from NODE_PATH, which the
# flake sets. A layer whose library is genuinely missing fails rather than skipping: a suite
# that reports green because it measured nothing is worse than one that reports red, and
# this file is what CI runs.
set -uo pipefail
cd "$(dirname "$0")/.."

status=0
NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "FAIL: no Node runtime found. The page needs only a browser; these checks need Node." >&2
  exit 1
fi
echo "node: $($NODE_BIN --version)"

echo "== syntax =="
for f in src/*.js tests/*.mjs tools/*.mjs; do
  if ! "$NODE_BIN" --check "$f" 2>&1 | sed "s|^|  $f: |"; then
    echo "FAIL $f does not parse"; status=1
  fi
done

echo "== the physics, measured against published numbers =="
# Every suite in tests/ runs. Not a list this file keeps by hand: a suite that exists and is
# never executed is exactly the failure this script exists to prevent.
# Each suite runs under a ceiling so a hang cannot sit on a runner for six hours.
SUITE_TIMEOUT="${SUITE_TIMEOUT:-600}"
for suite in tests/*.test.mjs; do
  printf '  -- %s\n' "$suite"
  timeout --signal=KILL "$SUITE_TIMEOUT" "$NODE_BIN" "$suite" || {
    # 137 is the ceiling: 128 + 9. Anything else is the suite's own verdict.
    echo "FAIL $suite (exit $?; ceiling ${SUITE_TIMEOUT}s)"; status=1
  }
done

echo "== generated page is fresh =="
# index.html is committed so a preview pane or a Pages URL can open it without a build. That
# only works if it is the current build, so compare bytes against a rebuild. The rebuild goes
# to a temporary file: the tree is read-only inside a Nix build.
tmp="$(mktemp -t soapfilm-build-XXXXXX.html)"
fresh=0
if ! "$NODE_BIN" tools/build.mjs "$tmp" > /dev/null; then
  echo "FAIL: build did not run (esbuild missing? run inside nix develop)"; status=1
elif [ ! -f index.html ]; then
  echo "FAIL: index.html is not committed; run node tools/build.mjs"; status=1
elif cmp -s "$tmp" index.html; then
  echo "  ok index.html matches src/"
  fresh=1
else
  echo "FAIL: index.html is stale; run node tools/build.mjs"; status=1
fi
rm -f "$tmp"

if [ "${1:-}" = "--browser" ]; then
  echo "== browser =="
  # A stale page is not a page worth driving: this layer paints the generated file, so with
  # index.html behind src/ it would report on source nobody is shipping -- and UPDATE_GOLDEN=1
  # would record baselines from it.
  if [ "$fresh" -ne 1 ]; then
    echo "FAIL browser layer skipped: the generated page does not match src/"; status=1
  elif ! bash tools/run-browser-check.sh; then
    echo "FAIL browser check (frames in .tmp/shots)"; status=1
  fi
fi

echo
if [ $status -eq 0 ]; then echo "all checks passed"; else echo "checks FAILED"; fi
exit $status
