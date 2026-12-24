#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/public/images"
TAILSCALE_VERSION="${TAILSCALE_VERSION:-1.82.5}"
mkdir -p "${OUT_DIR}"

echo "[build-rootfs] Building taildrive Alpine aarch64 EROFS image (tailscale ${TAILSCALE_VERSION})..."
docker buildx build \
  --platform linux/arm64 \
  --build-arg "TAILSCALE_VERSION=${TAILSCALE_VERSION}" \
  --target packager \
  -t taildrive-rootfs-packager:local \
  --load \
  "${ROOT_DIR}/guest"

CID="$(docker create taildrive-rootfs-packager:local true)"
trap 'docker rm -f "${CID}" >/dev/null 2>&1 || true' EXIT

IMG_NAME="taildrive-rootfs.erofs"
docker cp "${CID}:/out/${IMG_NAME}" "${OUT_DIR}/${IMG_NAME}"

SIZE_BYTES="$(wc -c < "${OUT_DIR}/${IMG_NAME}" | tr -d ' ')"
if command -v sha256sum >/dev/null 2>&1; then
  SHA256="$(sha256sum "${OUT_DIR}/${IMG_NAME}" | awk '{print $1}')"
else
  SHA256="$(shasum -a 256 "${OUT_DIR}/${IMG_NAME}" | awk '{print $1}')"
fi

cat > "${OUT_DIR}/manifest.json" <<EOF
{
  "image": "${IMG_NAME}",
  "url": "/images/${IMG_NAME}",
  "format": "erofs",
  "label": "kwroot",
  "distro": "taildrive",
  "tailscaleVersion": "${TAILSCALE_VERSION}",
  "sizeBytes": ${SIZE_BYTES},
  "sha256": "${SHA256}",
  "builtAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
}
EOF

echo "[build-rootfs] Wrote ${OUT_DIR}/${IMG_NAME} (${SIZE_BYTES} bytes, sha256=${SHA256})"
