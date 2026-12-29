import { svg } from '@spellbox/ui-kit';

// Static engraving only. All player-facing text is added separately as text nodes.
const repeat = (n: number, draw: (i: number) => string) => Array.from({ length: n }, (_, i) => draw(i)).join('');

export function astrolabe() {
  return svg(`<svg class="astrolabe" viewBox="-200 -200 400 400" aria-hidden="true">
    <defs>
      <linearGradient id="brass" x2=".35" y2="1">
        <stop stop-color="#9f7039"/><stop offset=".26" stop-color="#fff2b4"/>
        <stop offset=".56" stop-color="#ae8443"/><stop offset=".85" stop-color="#f1d79a"/><stop offset="1" stop-color="#a06a34"/>
      </linearGradient>
      <path id="point" d="M0 -199 L5 -181 14 -176 5 -172 0 -155 -5 -172 -14 -176 -5 -181Z"/>
    </defs>
    <g fill="none" stroke="url(#brass)">
      <circle r="176"/><circle r="169" opacity=".5"/><circle r="146" stroke-width="2"/>
      <circle r="130"/><circle r="123" stroke-dasharray="1 6" stroke-linecap="round"/>
      <circle r="101" opacity=".38"/>
      ${repeat(8, i => `<path transform="rotate(${i * 45})" d="M-46 -114 Q0 -79 46 -114" opacity=".55"/>`)}
    </g>
    <g fill="#edd28b">${repeat(120, i => `<path transform="rotate(${i * 3})" opacity="${i % 5 ? .48 : 1}" d="M-1 -164h2L0 ${i % 5 ? -158 : -149}Z"/>`)}</g>
    ${repeat(4, i => `<g transform="rotate(${i * 90})">
      <use href="#point" fill="url(#brass)"/><path d="M0 -184 3 -176 0 -168 -3 -176Z" fill="#251e27"/>
      <path transform="rotate(45)" d="M0 -184 6 -176 0 -168 -6 -176Z" fill="#f8d995"/>
    </g>`)}
  </svg>`);
}
