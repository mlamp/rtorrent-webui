#!/usr/bin/env bash
# Release rtorrent-webui under CalVer  YYYY.0M.MICRO
# (e.g. 2026.06.0). MICRO is the Nth release within the calendar month, from 0.
#
# Git tags are the SOURCE OF TRUTH for versions. This script only creates and pushes
# the annotated tag for HEAD. The Release workflow (.github/workflows/release.yml)
# then builds and pushes ghcr.io/mlamp/rtorrent-webui:<version> and :latest, and
# signs build provenance for the pushed digest. Images are never pushed from a
# workstation: deployments reject images without that attestation.
#
# Usage:
#   scripts/release.sh                 # auto: next micro for this month
#   scripts/release.sh 2026.06.3       # explicit override
set -euo pipefail
cd "$(dirname "$0")/.."

REMOTE="${RTWEBUI_REMOTE:-origin}"

# ── version ──────────────────────────────────────────────────────────────────
git fetch --quiet --tags "${REMOTE}" main
if [[ "${1:-}" =~ ^[0-9]{4}\.(0[1-9]|1[0-2])\.(0|[1-9][0-9]*)$ ]]; then
  VERSION="$1"
elif [[ -n "${1:-}" ]]; then
  echo "✗ ${1} is not YYYY.0M.MICRO (MICRO without leading zeros)" >&2; exit 1
else
  YM=$(date +%Y.%m)
  LAST=$(git tag --list "${YM}.*" | sed -nE "s/^${YM}\\.([0-9]+)$/\\1/p" | sort -n | tail -1)
  VERSION="${YM}.$(( ${LAST:+10#}${LAST:--1} + 1 ))"
fi
echo "▶ releasing rtorrent-webui ${VERSION}"

# ── guards ───────────────────────────────────────────────────────────────────
git rev-parse -q --verify "refs/tags/${VERSION}" >/dev/null && { echo "✗ git tag ${VERSION} already exists" >&2; exit 1; }
[[ -z "$(git status --porcelain)" ]] || { echo "✗ working tree dirty — commit first" >&2; exit 1; }
# The Release workflow refuses a tag on a commit that is not on main.
git merge-base --is-ancestor HEAD "refs/remotes/${REMOTE}/main" \
  || { echo "✗ HEAD is not on ${REMOTE}/main — merge first" >&2; exit 1; }

# ── tag + push ───────────────────────────────────────────────────────────────
git tag -a "${VERSION}" -m "rtorrent-webui ${VERSION}"
git push "${REMOTE}" "refs/tags/${VERSION}"
echo "✓ pushed tag ${VERSION}; the Release workflow publishes the image after the"
echo "  'release' environment is approved: https://github.com/mlamp/rtorrent-webui/actions/workflows/release.yml"
