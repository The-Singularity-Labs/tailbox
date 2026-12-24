#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${DIR}"

# Generate deterministic Taildrive fixture files (mediarw + docsro)
mkdir -p .state/headscale .state/exit-node .state/fileserver .state/tls fixtures/mediarw fixtures/docsro

# Generate self-signed TLS cert for local DERP TLS (used by Linux tailscaled inside Docker)
if [ ! -f .state/tls/server.crt ] || [ ! -f .state/tls/server.key ]; then
  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout .state/tls/server.key \
    -out .state/tls/server.crt \
    -days 30 \
    -subj "/CN=127.0.0.1" \
    -addext "subjectAltName=IP:127.0.0.1,IP:172.28.0.10,IP:172.28.0.11,DNS:localhost,DNS:headscale" >/dev/null 2>&1
fi

cat > fixtures/docsro/README.md <<'EOF'
# Taildrive Read-Only Fixture Share

This share is granted `access: "ro"` via `tailscale.com/cap/drive`.
Write operations (`PUT`, `MKCOL`, `MOVE`, `DELETE`) MUST return HTTP 403 Forbidden.
EOF

cat > fixtures/docsro/telemetry.csv <<'EOF'
timestamp,node,region,rtt_ms,bytes_tx
2026-12-23T10:00:00Z,exit-home,local,12.4,482910
2026-12-23T10:00:05Z,nas-01,local,18.1,1928374
2026-12-23T10:00:10Z,td-inner,local,15.7,847291
EOF

cat > fixtures/docsro/manifest.json <<'EOF'
{
  "share": "docsro",
  "access": "ro",
  "tailnet": "taildrive.test",
  "machine": "nas-01"
}
EOF

cat > fixtures/mediarw/notes.md <<'EOF'
# Media RW Fixture

Writable Taildrive share used by Phase 0 and Playwright E2E tests.
EOF

# Generate a deterministic 2 MiB binary file for HTTP 206 range-request verification
if [ ! -f fixtures/mediarw/sample-range.bin ]; then
  dd if=/dev/urandom of=fixtures/mediarw/sample-range.bin bs=65536 count=32 2>/dev/null
fi

# Generate a minimal valid seekable MP4 fixture if ffmpeg is available; otherwise 2 MiB zero/pattern file
if [ ! -f fixtures/mediarw/clip.mp4 ]; then
  if command -v ffmpeg >/dev/null 2>&1; then
    ffmpeg -y -f lavfi -i testsrc=duration=6:size=320x180:rate=15 \
      -f lavfi -i sine=frequency=440:duration=6 \
      -c:v libx264 -pix_fmt yuv420p -movflags +faststart \
      -c:a aac -shortest fixtures/mediarw/clip.mp4 >/dev/null 2>&1 || true
  fi
fi

# Pick docker-compose or docker compose
if command -v docker-compose >/dev/null 2>&1; then
  DC="docker-compose"
else
  DC="docker compose"
fi

echo "[headscale-harness] Starting docker compose stack..."
${DC} up -d

echo "[headscale-harness] Waiting for Headscale HTTP readiness..."
for i in $(seq 1 40); do
  if curl -fsS http://127.0.0.1:8080/health >/dev/null 2>&1 || curl -fsS http://127.0.0.1:8080/key?v=109 >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

# Create test user (idempotent)
USER_JSON="$(docker exec td-headscale headscale users list -o json 2>/dev/null || echo '[]')"
if ! echo "${USER_JSON}" | grep -q '"name": *"test"'; then
  docker exec td-headscale headscale users create test >/dev/null
fi
USER_ID="$(docker exec td-headscale headscale users list -o json | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); const u = d.find(x => x.name === 'test'); if (u) console.log(u.id);")"

echo "[headscale-harness] Applying Taildrive ACL/grants policy..."
docker exec td-headscale headscale policy set -f /etc/headscale/policy.hujson

mint_key() {
  local tag="$1"
  docker exec td-headscale headscale preauthkeys create \
    --user "${USER_ID}" \
    --reusable \
    --ephemeral \
    --expiration 24h \
    --tags "${tag}" | tail -n 1 | tr -d '[:space:]'
}

EXIT_KEY="$(mint_key tag:exit-node)"
FS_KEY="$(mint_key tag:fileserver)"
OUTER_KEY="$(mint_key tag:outer)"
INNER_KEY="$(mint_key tag:inner)"

echo "[headscale-harness] Joining ts-exit-node..."
docker exec td-exit-node tailscale up \
  --login-server=http://172.28.0.10:8080 \
  --auth-key="${EXIT_KEY}" \
  --hostname=exit-home \
  --advertise-exit-node \
  --advertise-routes=172.28.0.0/24 \
  --accept-dns=false

echo "[headscale-harness] Joining ts-fileserver and exporting Taildrive shares..."
docker exec td-fileserver tailscale up \
  --login-server=http://172.28.0.10:8080 \
  --auth-key="${FS_KEY}" \
  --hostname=nas-01 \
  --accept-dns=false

docker exec td-fileserver tailscale drive share mediarw /srv/taildrive/mediarw
docker exec td-fileserver tailscale drive share docsro /srv/taildrive/docsro
docker exec td-fileserver tailscale drive list

CONTROL_PUBKEY="$(curl -fsS 'http://127.0.0.1:8080/key?v=130' | node -e "const raw = require('fs').readFileSync(0,'utf8'); try { const j = JSON.parse(raw); console.log(j.publicKey || ''); } catch { console.log(raw.trim()); }")"

cat > "${DIR}/.env.test" <<EOF
HEADSCALE_CONTROL_URL=http://127.0.0.1:8088
HEADSCALE_INTERNAL_URL=http://172.28.0.10:8080
HEADSCALE_PUBLIC_KEY=${CONTROL_PUBKEY}
TS_EXIT_NODE=exit-home
TS_OUTER_AUTHKEY=${OUTER_KEY}
TS_INNER_AUTHKEY=${INNER_KEY}
TS_FILESERVER=nas-01
TS_TAILNET=taildrive.test
TS_SHARE_RW=mediarw
TS_SHARE_RO=docsro
EOF

echo "[headscale-harness] Ready! Wrote ${DIR}/.env.test"
docker exec td-headscale headscale nodes list
