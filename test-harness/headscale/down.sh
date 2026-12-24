#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${DIR}"

if command -v docker-compose >/dev/null 2>&1; then
  DC="docker-compose"
else
  DC="docker compose"
fi

${DC} down -v --remove-orphans || true
rm -rf "${DIR}/.state" "${DIR}/.env.test"
echo "[headscale-harness] Stopped and cleaned local state."
