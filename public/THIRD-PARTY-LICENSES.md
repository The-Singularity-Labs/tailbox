# Third-Party Licenses & GPL-2.0 Notices

## Scope of Hippocratic License 3.0 (First-Party Code)

All original first-party code authored in this repository (`src/`, `guest/vsockd/`, `guest/taildrive-init`, `public/sw.js`, `scripts/`, and `e2e/`) is licensed under the **Hippocratic License 3.0** (`eco-mil-my-sup-sv-tal`), found in [LICENSE.md](https://github.com/The-Singularity-Labs/tailbox/blob/main/LICENSE.md).

**Boundary Statement:** The Hippocratic License 3.0 applies **solely** to Tailbox's original first-party code. Tailbox imposes **no additional restrictions** on any third-party open-source software bundled or distributed alongside it. All third-party libraries, WebAssembly modules, and Linux guest binaries remain strictly under their respective upstream licenses (including GNU GPL-2.0, MIT, ISC, BSD, and Apache-2.0).

---

## Architecture Separation (Aggregate Distribution)

Tailbox communicates with GPL-licensed runtime binaries strictly across **separate VM, Web Worker, and IPC boundaries**:

1. **`unkernel.wasm` (`GPL-2.0-only`) & `taildrive-rootfs.erofs` (Alpine `3.21` `aarch64`):** Executed in a dedicated Web Worker (`src/worker/unkernel.worker.ts`) and loaded as standalone binary assets (`assetsInlineLimit: 0` in `vite.config.ts`). Tailbox communicates with the guest solely via `AF_VSOCK` binary frames (`src/protocol/frames.ts`).
2. **`ffmpeg-core.wasm` (`GPL-2.0-or-later`):** Lazy-loaded only when a user opens a legacy video format, executed inside `@ffmpeg/ffmpeg`'s separate Web Worker (`src/viewers/LegacyVideoViewer.ts`), and invoked via CLI-style `ff.exec([...])` arguments.

---

## Shipped GPL-2.0 Components & Corresponding Source

A verbatim copy of the GNU General Public License v2.0 is shipped with this distribution at [`licenses/GPL-2.0.txt`](licenses/GPL-2.0.txt).

| Component | Version | License | Upstream Source & Build Recipe |
|---|---|---|---|
| `unkernel` (Linux Wasm kernel) | `0.3.0-261211-8c60aa6` | `MIT AND GPL-2.0-only` | JS wrapper: MIT. Wasm Linux kernel: GPL-2.0-only. Upstream: `https://github.com/pithings/unkernel` (`https://unkernel.dev`) / npm `unkernel` |
| `@ffmpeg/core` | `0.13.0` | `GPL-2.0-or-later` | FFmpeg + `libx264` Wasm build. Upstream: `https://github.com/ffmpegwasm/ffmpeg.wasm` |
| Alpine Linux `3.21` `aarch64` rootfs (`taildrive-rootfs.erofs`) | `3.21` | Mixed (`GPL-2.0-only`, `GPL-2.0-or-later`, `MIT`, `BSD-3-Clause`) | Built deterministically by [`guest/Dockerfile`](https://github.com/The-Singularity-Labs/tailbox/blob/main/guest/Dockerfile) from Alpine `3.21` (`busybox`, `iproute2`, `iptables`, `util-linux`, `musl`, `ca-certificates`) and official Tailscale `1.82.5` `arm64` static binaries (`BSD-3-Clause`, `https://github.com/tailscale/tailscale`). Alpine APK source packages: `https://git.alpinelinux.org/aports/` |

---

## Permissive Front-End & Viewer Dependencies

| Package | Version | License |
|---|---|---|
| `@arrow-js/core` | `1.0.6` | `MIT` |
| `@awesome.me/webawesome` | `3.16.0` | `MIT` |
| `@ffmpeg/ffmpeg` | `0.13.0` | `MIT` |
| `@sqlite.org/sqlite-wasm` | `3.55.0-build1` | `Apache-2.0` |
| `docx-preview` | `0.4.1` | `Apache-2.0` |
| `dompurify` | `3.5.2` | `MPL-2.0 OR Apache-2.0` |
| `epubjs` | `0.3.93` | `BSD-2-Clause` |
| `highlight.js` | `11.13.0` | `BSD-3-Clause` |
| `lucide` | `0.511.0` | `ISC` |
| `marked` | `18.4.4` | `MIT` |
| `pdfjs-dist` | `6.5.438` | `Apache-2.0` |
| `pptx-preview` | `1.0.7` | `ISC` |
| `xlsx` | `0.18.5` | `Apache-2.0` |
