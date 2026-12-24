# Tailbox

Tailbox is a pure-frontend, zero-backend, installable PWA for browsing, previewing, uploading, and sharing links to files stored on **Tailscale Taildrive** shares.

Everything deploys as static files (HTML/CSS/JS/Wasm + a static guest rootfs image) with zero custom backend servers, zero Wisp relays, and zero extra configuration on your existing tailnet machines beyond stock `tailscaled`.

Live GitHub Pages target: `https://the-singularity-labs.github.io/tailbox/`

## Screenshots

### Desktop (Light & Dark Modes)

![Tailbox Desktop Light Mode](docs/screenshots/desktop-light.png)

![Tailbox Desktop Dark Mode and Thumbnail Grid](docs/screenshots/desktop-dark-grid.png)

### Mobile PWA

<table>
  <tr>
    <td align="center">
      <img src="docs/screenshots/mobile-files.png" alt="Tailbox Mobile Files View" width="280" /><br />
      <sub>Files View</sub>
    </td>
    <td align="center">
      <img src="docs/screenshots/mobile-viewer.png" alt="Tailbox Mobile File Viewer" width="280" /><br />
      <sub>File Viewer</sub>
    </td>
  </tr>
</table>

## Intended Users & Scope

Tailbox is built for **non-technical users** who need simple, Dropbox-like browser or mobile access to files already shared on a Tailscale tailnet without installing the native Tailscale app, mounting WebDAV drives, or navigating terminal commands.

### What Tailbox Replaces
- **OS WebDAV mounting friction:** No Finder/Explorer/Linux WebDAV configuration or flaky SMB mounts over remote networks.
- **Standalone file-browser servers:** Replaces running and maintaining Nextcloud, Filebrowser, or custom reverse proxies when your files already live on Taildrive.
- **Cloud-drive web UIs for personal archives:** Provides a clean, private web and mobile interface to browse photos, PDFs, Office documents, eBooks, and videos directly from your own machines.

### What Tailbox Does Not Replace
- **Two-way folder synchronization:** Use Syncthing, rclone, or native OS sync tools for offline local folder mirrors.
- **Hardware-transcoding media servers:** High-bitrate 4K libraries and multi-client transcoding belong on Plex or Jellyfin.
- **Real-time collaborative editing:** Office viewers (`.docx`, `.xlsx`, `.pptx`) are read-only local previews.
- **Bulk multi-terabyte backups:** Browser traffic tunnels over Tailscale DERP WebSockets (`wss://`), which is ideal for browsing, reading, uploads, and moderate video streaming rather than full-disk backups.

## How It Works (Double-Hop Architecture)

Because browsers cannot send CORS-free WebDAV requests (`PROPFIND`, `MKCOL`, `MOVE`, etc.) directly to `100.100.100.100:8080`, Tailbox runs a real Linux `tailscaled` daemon inside **`unkernel`** (WebAssembly Linux guest) in a Web Worker:

1. **Outer Hop (Host JS Tailscale):** Connects via `wss://` WebSockets through Tailscale DERP relays and routes guest traffic through one of your tailnet's existing **Exit Nodes**.
2. **Inner Hop (Guest `aarch64` `tailscaled`):** Joins your tailnet using policy-routed `tailscale1` (`fwmark 0x52`) and exposes Taildrive's Quad100 endpoint (`http://100.100.100.100:8080`).
3. **`AF_VSOCK:5000` Multiplexed Bridge (`taildrive-vsockd`):** A small static Go daemon streams WebDAV metadata and byte-range requests between the browser Worker and the guest with backpressure, cancellation, and stale-socket protection (`DisableKeepAlives: true` + 1-time retry on idempotent reads).
4. **Service Worker Streaming Proxy (`public/sw.js`):** Serves `/__taildrive/...` with per-session token protection (`403` without token), HTTP `206 Partial Content` Range streaming, COOP/COEP header fallback for static hosts like GitHub Pages, and permanent caching for content-hashed Wasm assets (`ffmpeg-core`, `unkernel`) and the guest rootfs image.

## Why This Stack

Every dependency in Tailbox was chosen to keep the app **100% static, zero-backend, fast to load, and maintainable long-term**:

- **Vite (Static SPA + ES Module Workers):** Builds cleanly to static files for GitHub Pages (with full subpath `BASE_URL` support), handles ES module Web Workers for `unkernel`, and automatically code-splits heavy viewer libraries into lazy chunks that only download when a user opens that file type.
- **ArrowJS (`@arrow-js/core` v1):** Tiny, zero-virtual-DOM reactive UI runtime built directly on native tagged template literals (`html`, `reactive`, `component`). With no JSX compiler or framework runtime overhead, the core UI stays lightweight, binds native DOM and Web Component `CustomEvent`s directly, and keeps viewer contracts serializable and sandbox-ready.
- **Web Awesome (`@awesome.me/webawesome`) + `lucide`:** Accessible, actively maintained MIT Web Components (successor to Shoelace) cherry-picked by module (`split-panel`, `breadcrumb`, `dialog`, `badge`, `skeleton`, `spinner`, `details`) paired with lightweight `lucide` SVG icons.
- **`unkernel` + Alpine `aarch64` `tailscaled` + Go `AF_VSOCK` Bridge:** Running the official Linux `tailscaled` inside a browser Wasm guest is the only pure-frontend way to speak Taildrive's native Quad100 PeerAPI WebDAV protocol without standing up a sidecar server or Wisp proxy. The tiny static Go bridge keeps memory overhead minimal and safely isolates all HTTP traffic to `100.100.100.100:8080`.
- **Service Worker (`public/sw.js`):** Solves three static-hosting constraints at once: Range-capable `206` media streaming straight to native `<video>`/`<audio>`/`<iframe>` elements, COOP/COEP isolation headers on hosts like GitHub Pages that ignore `_headers`, and persistent cache-first storage for large Wasm/rootfs binaries.
- **Pure-Frontend Lazy Viewers (`@ffmpeg/ffmpeg`, `epubjs`, `docx-preview`, `xlsx`, `pptx-preview`, `marked` + `DOMPurify`, `highlight.js`):** Keeps initial page load small while rendering legacy videos, eBooks, and Office documents locally in the browser with zero third-party cloud preview servers or data leakage.

## Features

- **Warm Light & Dark Themes + List/Grid Views + Mobile PWA:** One-click Light/Dark mode toggle, switchable List and on-demand Photo/Video Thumbnail Grid views (per-file **Preview** button, folder-wide **Load Previews** queue, and persistent IndexedDB + memory LRU cache of downscaled WebP thumbnails), responsive desktop 3-pane workspace and single-pane mobile layout (`Shares`, `Files`, `Viewer`), installable on iOS and Android (`Add to Home Screen`).
- **3-step guided setup:** Persistent random device name (`tailbox-<4hex>`, editable on Step 1), auto-opened Tailscale login tabs, one-tap Exit Node cards, opt-in `Remember this device` (OPFS/IndexedDB, never stores raw auth keys), and a default **24-hour session expiry**.
- **Linkable hash (`#`) routing:** Shareable URLs pointing directly to any folder or file (for example `https://the-singularity-labs.github.io/tailbox/#/tailnet/nas/photos/trip.jpg`), plus one-click **Copy Link** buttons in the toolbar, rows, viewer header, and File Details drawer.
- **Full WebDAV read/write:** Browse, upload (drag-and-drop or picker), create folders, rename/move, delete, download, and enforce Tailscale `ro` vs `rw` permissions.
- **Built-in pure-frontend file viewers:**
  - **Images:** `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.bmp`, `.avif` (zoom/pan + Blob fallback)
  - **PDF:** Streaming iframe under COEP with `Reload as Blob` fallback
  - **Native Audio/Video:** `.mp4`, `.webm`, `.mov`, `.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a` (`206` Range scrubbing)
  - **Legacy Video (lazy `@ffmpeg/ffmpeg` Wasm):** `.wmv`, `.flv`, `.avi`, `.mkv`, `.mpeg`, `.mpg`, `.3gp`, `.m2ts`, `.mts`, and `video/mp2t` `.ts` (remux-first, fast H.264/AAC fallback, cached by Service Worker)
  - **eBooks (lazy `epubjs`):** `.epub` reader with chapters, font size controls, responsive paginated book spreads, and automatic last-page persistence
  - **Microsoft Office (lazy):** `.docx` (`docx-preview`), `.xlsx`/`.xls`/`.ods` (`xlsx` multi-sheet table viewer), `.pptx` (`pptx-preview`)
  - **HTML (Sandboxed):** `.html`, `.htm`, `.xhtml` rendered in an isolated `srcdoc` iframe with scripts disabled by default, opt-in opaque-origin **Enable Scripts** mode (for self-contained HTML apps/reports), and a **View Source** toggle
  - **Markdown, Code, JSON/CSV & Hex:** `marked` + `DOMPurify`, `highlight.js`, collapsible JSON/CSV views, binary hex dump
- **Diagnostics & Recovery:** **Details** drawer showing rich file metadata, live tunnel telemetry, diagnostic logs, and a **Reboot Tailscale Tunnel** button that cleanly restarts the guest VM and `tailscaled` without signing you out.

## Tailscale Prerequisites

1. At least one online machine on your tailnet advertising an **Exit Node** and approved in Tailscale Admin (the same machine serving your Taildrive share can do both with `tailscale set --advertise-exit-node`).
2. At least one machine sharing a folder with `tailscale drive share <name> <path>`.
3. Tailscale ACL grants allowing authorized users' devices to use the Exit Node and access the Taildrive shares (`tailscale.com/cap/drive`).
4. Recommended: in **Tailscale Admin Console -> Settings -> Device management -> Key expiry**, set key expiry to **1 day** so Tailscale also enforces daily re-authentication server-side.

## Local Development

```bash
npm install
npm run dev          # Serves http://127.0.0.1:5173/ (demo mode: /?mock=1)
npm run test:unit    # Vitest unit tests
npm run typecheck    # TypeScript check
npm run build        # Production build to dist/
```

### Rebuild the Guest Rootfs Image

Requires Docker / OrbStack (`aarch64` Alpine `3.21` + `tailscaled` + `taildrive-vsockd`):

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

The workflow at `.github/workflows/deploy-pages.yml` builds the `aarch64` guest rootfs image (`./guest/build-rootfs.sh`), bundles all static JS/CSS/Wasm/icon assets with zero external CDN dependencies, and deploys `dist/` to GitHub Pages on every push to `main`.

1. Push this repo to `https://github.com/The-Singularity-Labs/tailbox`.
2. In GitHub **Settings -> Pages**, set **Source** to **GitHub Actions**.
3. Open `https://the-singularity-labs.github.io/tailbox/`.

## FAQ & Common Misconceptions

### Why do I need an Exit Node just to reach another machine on my own tailnet?
Browsers cannot open raw UDP sockets or arbitrary TCP sockets, and Tailscale's lightweight JavaScript/Wasm client only speaks outbound `wss://` to Tailscale's control plane and DERP relays (it does not implement Taildrive's PeerAPI or `100.100.100.100:8080` WebDAV translator). To run the real Linux `tailscaled` daemon inside the `unkernel` guest without deploying a custom server-side Wisp or WebSocket proxy, the outer JS Tailscale hop routes the guest's outbound TCP `:443` control/DERP connections through an existing Exit Node on your tailnet. No extra box is required: the machine already serving your Taildrive share is running `tailscaled`, so running `tailscale set --advertise-exit-node` on that same host and approving it in Tailscale Admin is enough.

### Will a Mullvad VPN Exit Node work?
**No.** Mullvad exit nodes only accept direct UDP WireGuard connections and do not register on Tailscale's DERP relay servers (`HomeDERP = 0`). Because web browsers cannot send raw UDP packets, Tailbox's outer hop must relay all WireGuard traffic over Tailscale DERP WebSockets (`wss://`). You need a standard Tailscale Exit Node (such as a home NAS, Raspberry Pi, Apple TV, Mac, or Linux VM running `tailscale set --advertise-exit-node`), which connects to DERP normally.

### Why does signing in register two devices (`tailbox-<hex>` and `tailbox-<hex>-drive`)?
Each hop is an independent Tailscale node with a distinct job:
- `tailbox-<hex>` (**Outer Hop**): Runs in browser JavaScript over DERP WebSockets to provide outbound network egress via your Exit Node.
- `tailbox-<hex>-drive` (**Inner Hop**): Runs stock Linux `tailscaled` inside the Wasm VM (`tailscale1`, policy-routed via `fwmark 0x52`) to negotiate PeerAPI sessions and serve Quad100 (`100.100.100.100:8080`).

When `Remember this device` is enabled (the default), both node identities are persisted locally in OPFS/IndexedDB so reloading the page reuses the exact same two devices instead of creating duplicates.

### Why not just run FileBrowser, Copyparty, or Nextcloud behind `tailscale serve`?
If all your files live on one server and you want a daemon running 24/7 on that box, those are great tools. Tailbox solves a different problem:
1. **Zero extra software on your hosts:** Any machine already sharing folders with native `tailscale drive share` works out of the box.
2. **Multi-machine aggregation:** Quad100 (`100.100.100.100:8080`) aggregates shares across *every* machine on your tailnet under one unified folder tree rather than one web server per host.
3. **Clientless access from locked-down devices:** Works in a standard browser tab when you cannot install the native Tailscale client or mount OS WebDAV drives.

### Does my data pass through GitHub Pages or any third-party server?
**No.** GitHub Pages only serves static HTML, JS, CSS, Wasm, and the read-only Alpine rootfs image. Once loaded, your Tailscale keys live exclusively in your browser's local storage (OPFS/IndexedDB), and all file metadata and byte streams stay end-to-end encrypted inside WireGuard tunnels over Tailscale DERP between your browser, your Exit Node, and your Taildrive peers. Even legacy video conversion (`@ffmpeg/ffmpeg`), EPUB rendering, and Office previews execute 100% locally in WebAssembly.

### What if I don't trust a hosted `github.io` URL with a tailnet login?
You shouldn't have to:
- **Self-host the static build anywhere:** Run `npm run build` and serve `dist/` from an internal Caddy/Nginx box, `tailscale serve`, Cloudflare Pages, or S3.
- **Lock down Tailbox nodes with Tailscale ACLs:** Assign a tag or scope permissions so Tailbox devices can *only* use Exit Nodes and access specific Taildrive shares (with zero SSH or general LAN/port access):

```json
{
  "tagOwners": {
    "tag:tailbox": ["autogroup:admin"]
  },
  "acls": [
    {
      "action": "accept",
      "src": ["tag:tailbox"],
      "dst": ["autogroup:internet:*"]
    }
  ],
  "grants": [
    {
      "src": ["tag:tailbox"],
      "dst": ["tag:nas"],
      "app": {
        "tailscale.com/cap/drive": [{ "shares": ["media", "docs"], "access": "ro" }]
      }
    }
  ]
}
```

### Isn't downloading a Linux kernel + rootfs (~68 MB) in the browser huge?
On the very first visit, the browser downloads `unkernel.wasm` (~13 MB) and `taildrive-rootfs.erofs` (~55 MB) (plus `@ffmpeg/core` ~35 MB only if you open a legacy `.wmv`/`.flv`/`.avi`/`.mkv` video). The Service Worker caches all of these permanently (`cache-first`, busted automatically by SHA-256 hash on updates), so subsequent visits boot straight from local disk cache with zero re-download.

### Why didn't you just compile `tailscaled` to Wasm (`GOOS=js GOARCH=wasm`) instead of booting Linux?
Tailscale's `js/wasm` build (used by Tailscale SSH Console) strips out the OS-dependent `taildrive` Quad100 listener and `PeerAPI` filesystem plumbing, and browser `fetch()` cannot issue cross-origin WebDAV methods (`PROPFIND`, `MKCOL`, `MOVE`) without CORS preflight support that Taildrive does not send. Running unmodified `aarch64` `tailscaled` inside `unkernel` and bridging over in-memory `AF_VSOCK` avoids maintaining a custom Go fork of Tailscale while keeping 100% compatibility with upstream Taildrive.

### What are the throughput and mobile background limits?
- **Throughput:** Because browsers lack raw UDP sockets, traffic always relays over WebSockets (`wss://`) via Tailscale DERP rather than direct peer-to-peer UDP. Browsing, reading EPUBs/PDFs/Office docs, uploading files, and streaming standard 720p/1080p video work well; saturating gigabit LAN speeds or streaming high-bitrate 4K remuxes is not the goal.
- **Mobile tab suspension:** Mobile OSes (especially iOS Safari/PWA) aggressively freeze backgrounded tabs and Web Workers after ~30 seconds. Keep Tailbox in the foreground during large uploads; if the OS suspends the tunnel while backgrounded, use **Details -> Reboot Tailscale Tunnel** (or reload) to reconnect.

## License

This project is licensed under the [Hippocratic License 3.0](LICENSE.md) (`eco-mil-my-sup-sv-tal`).
