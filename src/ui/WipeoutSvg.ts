import { html, type ArrowTemplate } from '@arrow-js/core';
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
    `<g class="wo-wire-accent">` +
    `<polyline class="wo-draw-fast" points="315,610 375,585 360,645"></polyline>` +
    `<polyline class="wo-draw-fast" points="365,588 425,563 410,623"></polyline>` +
    `<polyline class="wo-draw-fast" points="725,432 768,414 756,458"></polyline>` +
    `<circle cx="945" cy="245" r="4"></circle>` +
    `<circle cx="470" cy="350" r="5"></circle>` +
    `<line x1="1490" y1="60" x2="1560" y2="60"></line>` +
    `<line x1="1525" y1="25" x2="1525" y2="95"></line>` +
    `</g>` +
    `</svg>`,
];

export const WipeoutBackdrop = () => html`
  <div class="${() => currentBackdropClass()}" aria-hidden="true">
    ${html(BACKDROP_SVG_STRINGS)}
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
