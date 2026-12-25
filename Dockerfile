# syntax=docker/dockerfile:1

# 1. Build the static Go AF_VSOCK bridge for the linux/arm64 guest
FROM --platform=linux/arm64 golang:1.23-alpine AS vsockd-builder
WORKDIR /src
COPY guest/vsockd/go.mod guest/vsockd/go.sum ./
RUN go mod download
COPY guest/vsockd/*.go ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -ldflags="-s -w" -o /out/taildrive-vsockd .

# 2. Assemble the Alpine 3.21 arm64 rootfs with pinned Tailscale static binaries
FROM --platform=linux/arm64 alpine:3.21 AS rootfs-stage
ARG TAILSCALE_VERSION=1.82.5

RUN apk add --no-cache \
      ca-certificates \
      iproute2 \
      iptables \
      util-linux \
      curl \
      tar \
      gzip \
    && rm -rf /var/cache/apk/* /usr/share/man /usr/share/doc

RUN curl -fsSL "https://pkgs.tailscale.com/stable/tailscale_${TAILSCALE_VERSION}_arm64.tgz" -o /tmp/ts.tgz \
    && tar -xzf /tmp/ts.tgz -C /tmp \
    && mv "/tmp/tailscale_${TAILSCALE_VERSION}_arm64/tailscale" /usr/local/bin/tailscale \
    && mv "/tmp/tailscale_${TAILSCALE_VERSION}_arm64/tailscaled" /usr/local/bin/tailscaled \
    && chmod 0755 /usr/local/bin/tailscale /usr/local/bin/tailscaled \
    && rm -rf /tmp/ts.tgz "/tmp/tailscale_${TAILSCALE_VERSION}_arm64"

COPY --from=vsockd-builder /out/taildrive-vsockd /usr/local/bin/taildrive-vsockd
COPY guest/taildrive-init /usr/local/sbin/kw-init
RUN chmod 0755 /usr/local/bin/taildrive-vsockd /usr/local/sbin/kw-init \
    && mkdir -p /usr/lib /var/lib/tailscale /var/run/tailscale /etc/taildrive \
    && printf 'taildrive\n' > /usr/lib/kw-distro \
    && printf 'taildrive-alpine-3.21-ts%s\n' "${TAILSCALE_VERSION}" > /usr/lib/kw-image

FROM --platform=linux/arm64 alpine:3.21 AS rootfs-packager
RUN apk add --no-cache e2fsprogs erofs-utils coreutils
COPY --from=rootfs-stage / /rootfs
RUN rm -rf /rootfs/proc/* /rootfs/sys/* /rootfs/dev/* /rootfs/tmp/* /rootfs/var/cache/apk/* \
    && mkdir -p /rootfs/proc /rootfs/sys /rootfs/dev /rootfs/tmp /rootfs/run /out \
    && mkfs.erofs -L kwroot -zlz4hc,9 /out/taildrive-rootfs.erofs /rootfs

# 3. Build the static Tailbox frontend + Wasm assets
FROM --platform=$BUILDPLATFORM node:24-alpine AS app-builder
WORKDIR /app
ARG TAILSCALE_VERSION=1.82.5
ARG VITE_BASE_PATH=/

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
COPY --from=rootfs-packager /out/taildrive-rootfs.erofs /app/public/images/taildrive-rootfs.erofs

RUN SIZE_BYTES="$(wc -c < /app/public/images/taildrive-rootfs.erofs | tr -d ' ')" \
    && SHA256="$(sha256sum /app/public/images/taildrive-rootfs.erofs | awk '{print $1}')" \
    && printf '{\n  "image": "taildrive-rootfs.erofs",\n  "url": "/images/taildrive-rootfs.erofs",\n  "format": "erofs",\n  "label": "kwroot",\n  "distro": "taildrive",\n  "tailscaleVersion": "%s",\n  "sizeBytes": %s,\n  "sha256": "%s",\n  "builtAt": "%s"\n}\n' \
      "${TAILSCALE_VERSION}" "${SIZE_BYTES}" "${SHA256}" "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" \
      > /app/public/images/manifest.json \
    && VITE_BASE_PATH="${VITE_BASE_PATH}" npm run build

# 4. Serve static assets from Chainguard's minimal non-root nginx image
FROM cgr.dev/chainguard/nginx:latest
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=app-builder /app/dist /usr/share/nginx/html
EXPOSE 8080
