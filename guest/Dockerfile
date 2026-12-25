# syntax=docker/dockerfile:1
FROM --platform=linux/arm64 golang:1.23-alpine AS vsockd-builder
WORKDIR /src
COPY vsockd/go.mod vsockd/go.sum ./
RUN go mod download
COPY vsockd/*.go ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -ldflags="-s -w" -o /out/taildrive-vsockd .

FROM --platform=linux/arm64 alpine:3.21 AS rootfs-stage
# Pinned as the tested baseline against unkernel's Wasm Linux kernel,
# fwmark 0x52 policy routing, and Taildrive Quad100 PeerAPI.
# Override at build time with: TAILSCALE_VERSION=<version> ./guest/build-rootfs.sh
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

# Install official static arm64 tailscale/tailscaled binaries
RUN curl -fsSL "https://pkgs.tailscale.com/stable/tailscale_${TAILSCALE_VERSION}_arm64.tgz" -o /tmp/ts.tgz \
    && tar -xzf /tmp/ts.tgz -C /tmp \
    && mv "/tmp/tailscale_${TAILSCALE_VERSION}_arm64/tailscale" /usr/local/bin/tailscale \
    && mv "/tmp/tailscale_${TAILSCALE_VERSION}_arm64/tailscaled" /usr/local/bin/tailscaled \
    && chmod 0755 /usr/local/bin/tailscale /usr/local/bin/tailscaled \
    && rm -rf /tmp/ts.tgz "/tmp/tailscale_${TAILSCALE_VERSION}_arm64"

COPY --from=vsockd-builder /out/taildrive-vsockd /usr/local/bin/taildrive-vsockd
COPY taildrive-init /usr/local/sbin/kw-init
RUN chmod 0755 /usr/local/bin/taildrive-vsockd /usr/local/sbin/kw-init \
    && mkdir -p /usr/lib /var/lib/tailscale /var/run/tailscale /etc/taildrive \
    && printf 'taildrive\n' > /usr/lib/kw-distro \
    && printf 'taildrive-alpine-3.21-ts%s\n' "${TAILSCALE_VERSION}" > /usr/lib/kw-image

# Build read-only ext4 image labelled "kwroot" using e2fsprogs (works cleanly inside Docker)
FROM --platform=linux/arm64 alpine:3.21 AS packager
RUN apk add --no-cache e2fsprogs erofs-utils coreutils
COPY --from=rootfs-stage / /rootfs
RUN rm -rf /rootfs/proc/* /rootfs/sys/* /rootfs/dev/* /rootfs/tmp/* /rootfs/var/cache/apk/* \
    && mkdir -p /rootfs/proc /rootfs/sys /rootfs/dev /rootfs/tmp /rootfs/run /out \
    && mkfs.erofs -L kwroot -zlz4hc,9 /out/taildrive-rootfs.erofs /rootfs
