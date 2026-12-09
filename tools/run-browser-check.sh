#!/usr/bin/env bash
# Run the headless-browser check.
#
# Playwright and its browsers come from the environment when there is one to take:
# `nix develop` exports PLAYWRIGHT_ENTRY and PLAYWRIGHT_BROWSERS_PATH from the pair pinned
# in flake.nix. Where nothing is exported they stay unset and Playwright resolves its own,
# and an empty variable is not the same as an absent one -- browser-check.mjs would read
# PLAYWRIGHT_ENTRY='' as a module id and import nothing useful.
#
# Asking for --browser and not having a browser is a failure, not a skip: the one layer that
# proves the page paints is the one that must not shrug.
set -euo pipefail

if ! command -v node >/dev/null 2>&1; then
  echo "no node on PATH; run this inside \`nix develop\`" >&2
  exit 1
fi

mkdir -p .tmp/shots

# Which engine, and where its binary lives. CI runs Chromium, which is what the committed
# goldens are painted with. Firefox is offered because a container can be allowed to start
# Firefox and not Chromium, and not being able to look at the page is a worse trade than
# knowing the baselines belong to the other engine -- so browser-check.mjs names the engine
# in every failure it reports.
ENGINE="${BROWSER:-chromium}"
export BROWSER="$ENGINE"

if [ -z "${BROWSER_PATH:-}" ]; then
  case "$ENGINE" in
    chromium) pattern="chromium-*/chrome-linux*/chrome" ;;
    firefox)  pattern="firefox-*/firefox/firefox" ;;
    *)        pattern="" ;;
  esac
  found=""
  if [ -n "$pattern" ] && [ -n "${PLAYWRIGHT_BROWSERS_PATH:-}" ]; then
    found="$(ls -1 "$PLAYWRIGHT_BROWSERS_PATH"/$pattern 2>/dev/null | sort -V | tail -1 || true)"
  fi
  if [ -z "$found" ] && [ -n "$pattern" ]; then
    found="$(ls -1 /nix/store/*playwright-browsers*/$pattern 2>/dev/null | sort -V | tail -1 || true)"
  fi
  if [ -n "$found" ]; then
    export BROWSER_PATH="$found"
    export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$(dirname "$(dirname "$(dirname "$found")")")}"
  elif [ -n "$pattern" ]; then
    echo "note: no $ENGINE binary under ${PLAYWRIGHT_BROWSERS_PATH:-/nix/store/*playwright-browsers*}; letting Playwright resolve its own" >&2
  fi
fi

# No apostrophe inside a ${VAR:-default}: bash 5.3 reads the quote as opening a new one and
# the whole file dies at parse time with "unexpected EOF", while the dev shell bash accepts it.
echo "engine:      $ENGINE"
echo "playwright:  ${PLAYWRIGHT_ENTRY:-resolved by Playwright itself}"
echo "browser:     ${BROWSER_PATH:-resolved by Playwright itself}"

exec node tools/browser-check.mjs "${1:-.tmp/shots}"
