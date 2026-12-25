# Tailbox Architecture & Development

## Double-Hop Architecture

Because browsers cannot send CORS-free WebDAV requests (`PROPFIND`, `MKCOL`, `MOVE`, etc.) directly to `100.100.100.100:8080`, Tailbox runs a real Linux `tailscaled` daemon inside **`unkernel`** (WebAssembly Linux guest) in a Web Worker:

1. **Outer Hop (Host JS Tailscale):** Connects via `wss://` WebSockets through Tailscale DERP relays and routes guest traffic through one of your tailnet's existing **Exit Nodes**.
2. **Inner Hop (Guest `aarch64` `tailscaled`):** Joins your tailnet using policy-routed `tailscale1` (`fwmark 0x52`) and exposes Taildrive's Quad100 endpoint (`http://100.100.100.100:8080`).
3. **`AF_VSOCK:5000` Multiplexed Bridge (`taildrive-vsockd`):** A small static Go daemon streams WebDAV metadata and byte-range requests between the browser Worker and the guest with backpressure, cancellation, and stale-socket protection (`DisableKeepAlives: true` + 1-time retry on idempotent reads).
4. **Service Worker Streaming Proxy (`public/sw.js`):** Serves `/__taildrive/...` with per-session token protection (`403` without token), HTTP `206 Partial Content` Range streaming, COOP/COEP header fallback for static hosts like GitHub Pages (applied to both navigation and `/assets/*` so module workers load cleanly), and permanent caching for content-hashed Wasm assets (`ffmpeg-core`, `unkernel`, `pdf.worker`) and the guest rootfs image.

## Why This Stack

Every dependency in Tailbox was chosen to keep the app **100% static, zero-backend, zero-CDN, fast to load, and maintainable long-term**:

- **Vite (Static SPA + ES Module Workers):** Builds cleanly to static files for GitHub Pages (with full subpath `BASE_URL` support), handles ES module Web Workers for `unkernel`, and automatically code-splits heavy viewer libraries into lazy chunks that only download when a user opens that file type.
- **ArrowJS (`@arrow-js/core` v1):** Tiny, zero-virtual-DOM reactive UI runtime built directly on native tagged template literals (`html`, `reactive`).
- **Web Awesome (`@awesome.me/webawesome`) + `lucide`:** Accessible MIT Web Components cherry-picked by module (`split-panel`, `breadcrumb`, `dialog`, `badge`, `skeleton`, `spinner`, `details`) paired with inline `lucide` SVG icons (default Font Awesome CDN icon library unregistered so zero external requests are made).
- **`unkernel` + Alpine `aarch64` `tailscaled` + Go `AF_VSOCK` Bridge:** Running unmodified `aarch64` `tailscaled` inside a browser Wasm guest is the only pure-frontend way to speak Taildrive's native Quad100 PeerAPI WebDAV protocol without standing up a sidecar server or Wisp proxy.
- **Pure-Frontend Lazy Viewers:** `pdfjs-dist`, `epubjs`, `docx-preview`, `xlsx`, `pptx-preview`, `marked` + `DOMPurify`, `highlight.js`, sandboxed `HtmlViewer`, and lazy `@ffmpeg/ffmpeg` Wasm all execute locally in the browser.

## Local Development

```bash
npm install
npm run dev          # Serves http://127.0.0.1:5173/ (demo mode: /?mock=1)
npm run test:unit    # Vitest unit tests
npm run typecheck    # TypeScript check
npm run build        # Production build to dist/
```

### Rebuild the Guest Rootfs Image

Requires Docker / OrbStack (`aarch64` Alpine `3.21` + `tailscaled` + `taildrive-vsockd`). `tailscaled` `1.82.5` is pinned as the tested baseline and can be overridden with `TAILSCALE_VERSION=<version> ./guest/build-rootfs.sh`:

```bash
./guest/build-rootfs.sh
```

### Go Bridge Tests

```bash
cd guest/vsockd
go test -v -race ./...
```

### Local Headscale Integration Harness & E2E Tests

Run a self-contained SQLite-backed Headscale `0.29.3` tailnet with Docker Compose (or Nix via `nix run ./test-harness/headscale#headscale-harness`):

```bash
./test-harness/headscale/bootstrap.sh
npm run test:e2e:headscale
./test-harness/headscale/down.sh
```

Run desktop + mobile UI E2E tests (mock mode, no Tailscale needed):

```bash
npx playwright test e2e/tactical-ui.spec.ts
```

## Deploying to GitHub Pages

The workflow at [`.github/workflows/deploy-pages.yml`](../.github/workflows/deploy-pages.yml) builds the `aarch64` guest rootfs image (`./guest/build-rootfs.sh`), bundles all static JS/CSS/Wasm/icon assets with zero external CDN dependencies, and deploys `dist/` to GitHub Pages on every push to `main`.

1. Push this repo to `https://github.com/The-Singularity-Labs/tailbox`.
2. In GitHub **Settings -> Pages**, set **Source** to **GitHub Actions**.
3. Open `https://the-singularity-labs.github.io/tailbox/`.
