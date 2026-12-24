import { html, type ArrowTemplate } from '@arrow-js/core';
import { formatProgressSummary, type DownloadProgress } from '../viewers/progress.ts';
import { state } from '../state/store.ts';

let lastNavKey = '';
let poseIndex = 0;
let animToggle = false;

function currentBackdropClass(): string {
  const navKey = `${state.currentPath}|${state.activeTabPath}|${state.mobilePane}|${state.viewMode}`;
  if (navKey !== lastNavKey) {
    lastNavKey = navKey;
    poseIndex = (poseIndex + 1) % 4;
    animToggle = !animToggle;
  }
  const blurred = state.connectionDrawerOpen || state.inspectorDrawerOpen ? ' is-blurred' : '';
  const pulse = animToggle ? ' pulse-a' : ' pulse-b';
  return `wo-backdrop pose-${poseIndex}${pulse}${blurred}`;
}

const BACKDROP_SVG_STRINGS = [
  `<svg class="wo-track-svg" viewBox="0 0 1600 900" fill="none" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid slice">` +
    `<g class="wo-cad-rings">` +
    `<g class="wo-cad-spin-slow">` +
    `<circle class="wo-cad-circle" cx="800" cy="450" r="410"></circle>` +
    `<circle class="wo-cad-circle-dash" cx="800" cy="450" r="365"></circle>` +
    `<circle class="wo-cad-circle-fine" cx="800" cy="450" r="315"></circle>` +
    `<line class="wo-cad-spoke" x1="800" y1="20" x2="800" y2="120"></line>` +
    `<line class="wo-cad-spoke" x1="800" y1="780" x2="800" y2="880"></line>` +
    `<line class="wo-cad-spoke" x1="370" y1="450" x2="470" y2="450"></line>` +
    `<line class="wo-cad-spoke" x1="1130" y1="450" x2="1230" y2="450"></line>` +
    `<line class="wo-cad-spoke" x1="505" y1="155" x2="565" y2="215"></line>` +
    `<line class="wo-cad-spoke" x1="1095" y1="155" x2="1035" y2="215"></line>` +
    `<line class="wo-cad-spoke" x1="505" y1="745" x2="565" y2="685"></line>` +
    `<line class="wo-cad-spoke" x1="1095" y1="745" x2="1035" y2="685"></line>` +
    `</g>` +
    `<g class="wo-cad-spin-rev">` +
    `<circle class="wo-cad-circle-accent" cx="800" cy="450" r="248"></circle>` +
    `<polygon class="wo-cad-poly" points="800,190 1025,320 1025,580 800,710 575,580 575,320"></polygon>` +
    `<polygon class="wo-cad-poly-fine" points="800,245 978,348 978,552 800,655 622,552 622,348"></polygon>` +
    `<rect class="wo-cad-tick" x="795" y="182" width="10" height="14"></rect>` +
    `<rect class="wo-cad-tick" x="795" y="704" width="10" height="14"></rect>` +
    `</g>` +
    `</g>` +
    `<g class="wo-industrial-truss">` +
    `<g class="wo-wire-subtle">` +
    `<line x1="-100" y1="780" x2="1700" y2="140"></line>` +
    `<line x1="-60" y1="860" x2="1720" y2="210"></line>` +
    `<line x1="120" y1="940" x2="1740" y2="275"></line>` +
    `<line x1="-140" y1="690" x2="1680" y2="95"></line>` +
    `</g>` +
    `<g class="wo-wire-main">` +
    `<path class="wo-draw" d="M-80 720 L480 490 L980 320 L1660 118"></path>` +
    `<path class="wo-draw" d="M-40 760 L515 516 L1005 338 L1670 132"></path>` +
    `<path class="wo-draw" d="M40 830 L575 560 L1045 368 L1685 152"></path>` +
    `<path class="wo-draw" d="M120 895 L635 602 L1085 395 L1700 172"></path>` +
    `<path class="wo-draw-fast" d="M120 640 L290 770"></path>` +
    `<path class="wo-draw-fast" d="M240 590 L395 705"></path>` +
    `<path class="wo-draw-fast" d="M360 540 L495 642"></path>` +
    `<path class="wo-draw-fast" d="M480 490 L595 582"></path>` +
    `<path class="wo-draw-fast" d="M620 440 L718 522"></path>` +
    `<path class="wo-draw-fast" d="M760 392 L842 462"></path>` +
    `<path class="wo-draw-fast" d="M900 346 L968 406"></path>` +
    `<path class="wo-draw-fast" d="M1040 302 L1096 352"></path>` +
    `<path class="wo-draw-fast" d="M1180 258 L1226 300"></path>` +
    `<path class="wo-draw-fast" d="M1320 216 L1356 250"></path>` +
    `<path class="wo-draw-fast" d="M1460 174 L1488 202"></path>` +
    `</g>` +
    `<g class="wo-wire-gate">` +
    `<polygon class="wo-fill-facet" points="40,540 220,330 470,350 610,590 540,760 480,740 535,600 425,415 245,400 105,565"></polygon>` +
    `<polyline class="wo-draw" points="40,540 220,330 470,350 610,590 540,760 480,740 535,600 425,415 245,400 105,565 40,540"></polyline>` +
    `<polyline class="wo-draw-fast" points="220,330 245,400"></polyline>` +
    `<polyline class="wo-draw-fast" points="470,350 425,415"></polyline>` +
    `<polyline class="wo-draw-fast" points="610,590 535,600"></polyline>` +
    `</g>` +
    `<g class="wo-wire-gate">` +
    `<polygon class="wo-fill-facet" points="860,340 945,245 1075,260 1135,380 1060,475 940,462 965,425 1040,435 1085,375 1045,298 962,288 905,352"></polygon>` +
    `<polyline class="wo-draw" points="860,340 945,245 1075,260 1135,380 1060,475 940,462 860,340"></polyline>` +
    `<polyline class="wo-draw-fast" points="905,352 962,288 1045,298 1085,375 1040,435 965,425 905,352"></polyline>` +
    `</g>` +
    `<g class="wo-wire-gate">` +
    `<polyline class="wo-draw-fast" points="1290,210 1335,162 1402,170 1432,232 1392,280 1330,272 1290,210"></polyline>` +
    `</g>` +
    `</g>` +
    `<g class="wo-geo-morph">` +
    `<g class="wo-wire-accent">` +
    `<polyline class="wo-draw-fast" points="315,610 375,585 360,645"></polyline>` +
    `<polyline class="wo-draw-fast" points="365,588 425,563 410,623"></polyline>` +
    `<polyline class="wo-draw-fast" points="725,432 768,414 756,458"></polyline>` +
    `<polygon class="wo-draw-fast" points="1220,560 1340,560 1370,590 1370,710 1250,710 1220,680"></polygon>` +
    `<polygon class="wo-draw-fast" points="1248,588 1342,588 1342,682 1248,682"></polygon>` +
    `<line x1="1205" y1="635" x2="1385" y2="635"></line>` +
    `<line x1="1295" y1="545" x2="1295" y2="725"></line>` +
    `<polygon class="wo-draw-fast" points="140,120 260,120 290,150 290,210 170,210 140,180"></polygon>` +
    `<circle cx="945" cy="245" r="5"></circle>` +
    `<circle cx="470" cy="350" r="6"></circle>` +
    `<line x1="1470" y1="60" x2="1560" y2="60"></line>` +
    `<line x1="1515" y1="15" x2="1515" y2="105"></line>` +
    `</g>` +
    `</g>` +
    `</svg>`,
];

export const WipeoutBackdrop = () => html`
  <div class="${() => currentBackdropClass()}" aria-hidden="true">
    ${html(BACKDROP_SVG_STRINGS)}
    <div class="wo-transition-wipe"></div>
  </div>
`;

export function wipeoutLoaderMarkup(label = 'LOADING', sub = ''): string {
  const safeLabel = label.replace(/[<>&"]/g, '');
  const safeSub = sub.replace(/[<>&"]/g, '');
  return (
    `<div class="wo-loader" role="status" aria-live="polite">` +
    `<svg class="wo-loader-svg" viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
    `<polygon class="wo-ring wo-ring-1" points="60,8 104,32 104,88 60,112 16,88 16,32"></polygon>` +
    `<polygon class="wo-ring wo-ring-2" points="60,22 92,40 92,80 60,98 28,80 28,40"></polygon>` +
    `<polygon class="wo-ring wo-ring-3" points="60,36 80,48 80,72 60,84 40,72 40,48"></polygon>` +
    `<polyline class="wo-chev wo-chev-1" points="48,54 60,44 72,54"></polyline>` +
    `<polyline class="wo-chev wo-chev-2" points="48,66 60,56 72,66"></polyline>` +
    `<polyline class="wo-chev wo-chev-3" points="48,78 60,68 72,78"></polyline>` +
    `</svg>` +
    `<div class="wo-loader-label">${safeLabel}</div>` +
    (safeSub ? `<div class="wo-loader-sub">${safeSub}</div>` : '') +
    `</div>`
  );
}

const SPINNER_SVG_STRINGS = [
  `<svg class="wo-loader-svg" viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
    `<polygon class="wo-ring wo-ring-1" points="60,8 104,32 104,88 60,112 16,88 16,32"></polygon>` +
    `<polygon class="wo-ring wo-ring-2" points="60,22 92,40 92,80 60,98 28,80 28,40"></polygon>` +
    `<polygon class="wo-ring wo-ring-3" points="60,36 80,48 80,72 60,84 40,72 40,48"></polygon>` +
    `<polyline class="wo-chev wo-chev-1" points="48,54 60,44 72,54"></polyline>` +
    `<polyline class="wo-chev wo-chev-2" points="48,66 60,56 72,66"></polyline>` +
    `<polyline class="wo-chev wo-chev-3" points="48,78 60,68 72,78"></polyline>` +
    `</svg>`,
];

export const wipeoutSpinnerSvgTemplate = (): ArrowTemplate => html(SPINNER_SVG_STRINGS);

const loaderTemplateCache = new Map<string, string[]>();

export function wipeoutLoaderTemplate(label = 'LOADING', sub = ''): ArrowTemplate {
  const key = `${label}::${sub}`;
  let strings = loaderTemplateCache.get(key);
  if (!strings) {
    strings = [`<div class="wo-loader-wrap">${wipeoutLoaderMarkup(label, sub)}</div>`];
    loaderTemplateCache.set(key, strings);
  }
  return html(strings);
}

export function createWipeoutLoader(label = 'LOADING', sub = ''): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'wo-loader-wrap';
  wrap.innerHTML = wipeoutLoaderMarkup(label, sub);
  return wrap;
}

export interface WipeoutProgressLoader {
  el: HTMLElement;
  setProgress: (p: DownloadProgress) => void;
  setPhase: (label: string, sub?: string) => void;
}

export function createWipeoutProgressLoader(label = 'LOADING', sub = ''): WipeoutProgressLoader {
  const el = createWipeoutLoader(label, sub);
  const inner = el.querySelector('.wo-loader');
  const labelEl = el.querySelector('.wo-loader-label') as HTMLElement | null;
  let subEl = el.querySelector('.wo-loader-sub') as HTMLElement | null;

  const track = document.createElement('div');
  track.className = 'wo-loader-progress-track';
  const fill = document.createElement('div');
  fill.className = 'wo-loader-progress-fill indeterminate';
  fill.setAttribute('data-testid', 'viewer-progress-bar');
  fill.style.width = '0%';
  track.append(fill);

  const telemetry = document.createElement('div');
  telemetry.className = 'wo-loader-telemetry tac-mono';
  telemetry.setAttribute('data-testid', 'viewer-progress-text');
  telemetry.textContent = 'Connecting...';

  inner?.append(track, telemetry);

  return {
    el,
    setProgress(p: DownloadProgress) {
      if (p.percent !== null) {
        fill.classList.remove('indeterminate');
        fill.style.width = `${Math.max(0, Math.min(100, p.percent))}%`;
      } else {
        fill.classList.add('indeterminate');
      }
      telemetry.textContent = formatProgressSummary(p);
    },
    setPhase(nextLabel: string, nextSub?: string) {
      if (labelEl) labelEl.textContent = nextLabel;
      if (nextSub !== undefined) {
        if (!subEl && inner) {
          subEl = document.createElement('div');
          subEl.className = 'wo-loader-sub';
          inner.insertBefore(subEl, track);
        }
        if (subEl) subEl.textContent = nextSub;
      }
      fill.classList.remove('indeterminate');
      fill.style.width = '100%';
      telemetry.textContent = nextSub || nextLabel;
    },
  };
}

const scanRowCache = new Map<number, string[]>();

export function wipeoutScanRowTemplate(variant: number): ArrowTemplate {
  let strings = scanRowCache.get(variant);
  if (!strings) {
    const delay = (variant * 0.14).toFixed(2);
    const barW = 110 + (variant % 3) * 45;
    strings = [
      `<div class="wo-scan-row" aria-hidden="true">` +
        `<svg class="wo-scan-svg" viewBox="0 0 600 20" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">` +
        `<line class="wo-scan-rail" x1="0" y1="10" x2="600" y2="10"></line>` +
        `<rect class="wo-scan-block-accent" x="-140" y="6" width="${barW}" height="8" style="animation-delay:${delay}s"></rect>` +
        `<rect class="wo-scan-block-cyan" x="-260" y="8" width="68" height="4" style="animation-delay:${(variant * 0.18 + 0.35).toFixed(2)}s"></rect>` +
        `<rect class="wo-scan-block-ghost" x="-90" y="9" width="28" height="2" style="animation-delay:${(variant * 0.11 + 0.65).toFixed(2)}s"></rect>` +
        `</svg>` +
        `</div>`,
    ];
    scanRowCache.set(variant, strings);
  }
  return html(strings);
}

const scanCardCache = new Map<number, string[]>();

export function wipeoutScanCardTemplate(variant: number): ArrowTemplate {
  let strings = scanCardCache.get(variant);
  if (!strings) {
    const delay = (variant * 0.16).toFixed(2);
    strings = [
      `<div class="wo-scan-card" aria-hidden="true">` +
        `<svg class="wo-scan-card-svg" viewBox="0 0 200 120" fill="none" xmlns="http://www.w3.org/2000/svg">` +
        `<polyline class="wo-scan-corner" points="10,26 10,10 26,10"></polyline>` +
        `<polyline class="wo-scan-corner" points="174,10 190,10 190,26"></polyline>` +
        `<polyline class="wo-scan-corner" points="10,94 10,110 26,110"></polyline>` +
        `<polyline class="wo-scan-corner" points="174,110 190,110 190,94"></polyline>` +
        `<line class="wo-scan-rail" x1="16" y1="42" x2="184" y2="42"></line>` +
        `<line class="wo-scan-rail" x1="16" y1="62" x2="184" y2="62"></line>` +
        `<line class="wo-scan-rail" x1="16" y1="82" x2="140" y2="82"></line>` +
        `<rect class="wo-scan-card-beam" x="-80" y="38" width="64" height="8" style="animation-delay:${delay}s"></rect>` +
        `<rect class="wo-scan-card-beam-cyan" x="-60" y="59" width="48" height="6" style="animation-delay:${(variant * 0.16 + 0.25).toFixed(2)}s"></rect>` +
        `</svg>` +
        `</div>`,
    ];
    scanCardCache.set(variant, strings);
  }
  return html(strings);
}

const SCAN_STRIP_STRINGS = [
  `<div class="wo-scan-strip" aria-hidden="true">` +
    `<svg class="wo-scan-strip-svg" viewBox="0 0 800 4" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">` +
    `<rect class="wo-scan-strip-red" x="-220" y="0" width="220" height="4"></rect>` +
    `<rect class="wo-scan-strip-cyan" x="-140" y="0" width="120" height="4"></rect>` +
    `</svg>` +
    `</div>`,
];

export const wipeoutScanStripTemplate = (): ArrowTemplate => html(SCAN_STRIP_STRINGS);
