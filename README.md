<p align="center">
  <img src="public/icons/tailbox.svg" alt="Tailbox" width="84" height="84" />
</p>

<h1 align="center">Tailbox</h1>

<p align="center">
  <strong>A pure-frontend, zero-backend Dropbox alternative for your Tailscale Taildrive shares.</strong>
</p>

<p align="center">
  <a href="https://the-singularity-labs.github.io/tailbox/"><img src="https://img.shields.io/badge/Live_App-GitHub_Pages-E50914?style=flat-square" alt="Live App" /></a>
  <a href="https://the-singularity-labs.github.io/tailbox/?mock=1"><img src="https://img.shields.io/badge/Demo_Mode-%3Fmock%3D1-68B5CA?style=flat-square" alt="Demo Mode" /></a>
  <a href="https://github.com/The-Singularity-Labs/tailbox/actions/workflows/deploy-pages.yml"><img src="https://github.com/The-Singularity-Labs/tailbox/actions/workflows/deploy-pages.yml/badge.svg" alt="Deploy Pages" /></a>
  <a href="LICENSE.md"><img src="https://img.shields.io/badge/License-HL3_%2B_GPL--2.0_Notices-15171C?style=flat-square" alt="License" /></a>
  <img src="https://img.shields.io/badge/Backend-Zero_(Static_PWA)-1B8A5A?style=flat-square" alt="Zero Backend" />
</p>

<p align="center">
  <a href="https://the-singularity-labs.github.io/tailbox/"><strong>Launch Tailbox →</strong></a>
  &nbsp;·&nbsp;
  <a href="https://the-singularity-labs.github.io/tailbox/?mock=1"><strong>Try Interactive Demo →</strong></a>
  &nbsp;·&nbsp;
  <a href="docs/architecture.md"><strong>Architecture &amp; Dev Docs →</strong></a>
</p>

---

**Tailbox** lets homelabbers give friends and family a clean, private, browser-based Dropbox alternative on top of **Tailscale Taildrive**—without deploying Nextcloud, Filebrowser, reverse proxies, or asking non-technical users to install the native Tailscale app or mount OS WebDAV drives.

Everything runs as static files (`HTML/CSS/JS/Wasm` + a static Linux guest rootfs) straight from GitHub Pages or any static host, with **zero custom backend servers** and **zero external CDN dependencies**.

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

---

## Who It's For

- **Homelabbers sharing with friends & family:** Share a folder once with `tailscale drive share` and send loved ones a link. They sign in via a 3-step browser flow and browse photos, PDFs, Office docs, eBooks, and videos from any phone or locked-down laptop.
- **What Tailbox replaces:** OS WebDAV mounting friction, standalone file-browser servers (Nextcloud/Filebrowser/Copyparty), and third-party cloud drives for personal archives.
- **What Tailbox does not replace:** Two-way folder sync (use Syncthing/rclone), hardware-transcoding 4K media servers (use Plex/Jellyfin), or multi-terabyte backups.

## Why "File Sharing Is All You Need"

With AI coding agents, personal software is shifting rapidly toward **self-contained single-file HTML web apps**—like [Bento Slides](https://bento.page) (`.bento.html` decks), SingleFile web archives, interactive calculators, and local dashboards.

When your software is a single `.html` file, you don't need a VPS, container orchestrator, or app store to distribute it to your family or team. Put those `.html` files in a Taildrive folder, and Tailbox's **sandboxed fullscreen HTML viewer** turns plain file sharing into a private, zero-server web app launcher—with scripts disabled by default and an opt-in opaque-origin sandbox when you want full interactivity.

---

## Quick Start

### 1. Tailscale Prerequisites (Host)
1. At least one online machine advertising an **Exit Node** (`tailscale set --advertise-exit-node` and approved in Tailscale Admin).
2. At least one folder shared with `tailscale drive share <name> <path>`.
3. Tailscale ACL grants allowing your users' devices to use the Exit Node and access `tailscale.com/cap/drive`.

### 2. Browser / Mobile Setup (User)
1. Open **[Tailbox](https://the-singularity-labs.github.io/tailbox/)** (or install it via **Add to Home Screen** on iOS / Android).
2. Click **Sign in with Tailscale** (optionally name your device, e.g. `mom-iphone`), pick your **Exit Node**, and approve folder access.
3. Browse, upload, preview, **Copy Link** (supports Android PWA deep links `#/...`), or **Share File** via your phone's native Share Sheet.

---

## Key Features & Built-In Viewers

All file previews run **100% locally in the browser** with zero third-party cloud preview servers:

- **Images & Thumbnail Grid:** `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.bmp`, `.avif` with on-demand **Preview** / **Load Previews** queue and persistent IndexedDB WebP thumbnail cache.
- **HTML (Sandboxed Fullscreen):** `.html`, `.htm`, `.xhtml` (including **SingleFile** archives and **Bento** decks up to 60 MB) with scripts off by default, opt-in opaque-origin **Enable Scripts**, **View Source**, and **Full Screen**.
- **PDF (Inline):** Self-hosted `pdfjs-dist` canvas renderer with zoom controls (works inline on mobile Chrome/Safari without broken external redirects).
- **Audio & Video:** Native `.mp4`, `.webm`, `.mov`, `.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a` (`206` Range scrubbing) + lazy `@ffmpeg/ffmpeg` Wasm converter for `.wmv`, `.flv`, `.avi`, `.mkv`, `.mpeg`, `.mpg`, `.3gp`, `.m2ts`, `.mts`.
- **eBooks & Office:** `.epub` (`epubjs` with chapter nav & last-page persistence), `.docx`, `.xlsx`/`.xls`/`.ods`, `.pptx`.
- **Markdown, Code, Data & Binary:** `marked` + `DOMPurify`, `highlight.js`, collapsible JSON/CSV tables, and hex dump.
- **Navigation & Sharing:** Click the **Tailbox** logo to return home, Android **Back** button history navigation, **Copy Link** deep links, and **Share File** (OS native Share Sheet in Details).

For deep dives on the **Double-Hop Wasm Architecture**, **Local Development**, **Building the Guest Rootfs**, and **Headscale E2E Testing**, see [**docs/architecture.md**](docs/architecture.md).

---

## FAQ

### Why do I need an Exit Node just to reach another machine on my own tailnet?
Browsers cannot open raw UDP or arbitrary TCP sockets, and Tailscale's lightweight JS client only speaks outbound `wss://` to Tailscale's control plane and DERP relays (it does not implement Taildrive's PeerAPI or `100.100.100.100:8080`). Routing the guest's outbound `:443` connections through an existing Exit Node lets Tailbox run unmodified Linux `tailscaled` inside `unkernel` without deploying a custom server-side Wisp proxy. The same machine serving your Taildrive share can also act as the Exit Node (`tailscale set --advertise-exit-node`).

### Will a Mullvad VPN Exit Node work?
**No.** Mullvad exit nodes only accept direct UDP WireGuard connections and do not register on Tailscale's DERP relay servers (`HomeDERP = 0`). Because browsers cannot send raw UDP packets, Tailbox's outer hop must relay WireGuard over Tailscale DERP WebSockets (`wss://`). Use any standard Tailscale Exit Node (home NAS, Mac, Linux box, Raspberry Pi, or Apple TV).

### Why does signing in register two devices (`tailbox-<hex>` and `tailbox-<hex>-drive`)?
Each hop is an independent Tailscale node:
- `tailbox-<hex>` (**Outer Hop**): Runs in browser JS over DERP WebSockets to provide network egress via your Exit Node.
- `tailbox-<hex>-drive` (**Inner Hop**): Runs stock Linux `tailscaled` inside the Wasm VM to negotiate PeerAPI sessions and serve Quad100 (`100.100.100.100:8080`).

When `Remember this device` is enabled (the default), both identities are persisted locally in OPFS/IndexedDB so reloads reuse the same two devices.

### Does my data pass through GitHub Pages or any third-party server?
**No.** GitHub Pages only serves static HTML, JS, CSS, Wasm, and the read-only Alpine rootfs image. Keys stay in your browser's local storage, and all file streams stay end-to-end encrypted inside WireGuard tunnels over Tailscale DERP between your browser, your Exit Node, and your Taildrive peers.

### What if I don't trust a hosted `github.io` URL with a tailnet login?
- **Self-host `dist/` anywhere:** Run `npm run build` and serve `dist/` from Caddy, Nginx, `tailscale serve`, Cloudflare Pages, or S3.
- **Lock down Tailbox nodes with Tailscale ACLs:**

```json
{
  "tagOwners": { "tag:tailbox": ["autogroup:admin"] },
  "acls": [{ "action": "accept", "src": ["tag:tailbox"], "dst": ["autogroup:internet:*"] }],
  "grants": [{
    "src": ["tag:tailbox"],
    "dst": ["tag:nas"],
    "app": { "tailscale.com/cap/drive": [{ "shares": ["media", "docs"], "access": "ro" }] }
  }]
}
```

### Isn't downloading a Linux kernel + rootfs (~68 MB) huge?
Demo mode (`?mock=1`) and Steps 1–2 (Tailscale sign-in and Exit Node selection) download **0 MB** of guest images because the Linux Wasm VM only boots after outer sign-in succeeds and an online Exit Node is selected. On the first live connection, `unkernel.wasm` (~13 MB uncompressed, **~5 MB gzipped** over the wire) is cached permanently by the Service Worker (`cache-first`, busted automatically by content hash on updates), and `taildrive-rootfs.erofs` (~55 MB) is fetched lazily on demand via HTTP `206` Range requests so only accessed blocks are transferred.

### Who can use Tailbox under the Hippocratic License 3.0 + GPL-2.0?
Nearly everyone—homelabbers, families, hobbyists, researchers, and normal businesses. Because Tailbox is a static client-side SPA for browsing your own Taildrive files, everyday personal and commercial use is completely fine. The **Hippocratic License 3.0** (`eco-mil-my-sup-sv-tal`) on Tailbox's first-party code only prohibits harmful uses such as military/weapons systems, fossil-fuel extraction, mass surveillance, or human-rights violations. Third-party runtime binaries (`unkernel.wasm`, `@ffmpeg/core`, Alpine rootfs) remain strictly under their own upstream licenses (including `GPL-2.0`) with zero extra restrictions. See [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md) for full notices.

---

## License

Tailbox's original first-party code is licensed under the [Hippocratic License 3.0](LICENSE.md) (`eco-mil-my-sup-sv-tal`). Third-party libraries, WebAssembly modules, and guest Linux binaries remain under their respective upstream licenses—see [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md) and [`public/licenses/GPL-2.0.txt`](public/licenses/GPL-2.0.txt).
