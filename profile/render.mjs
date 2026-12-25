#!/usr/bin/env node
/**
 * profile/render.mjs
 *
 * Draws every card twice (light + dark) into profile/cards/ and writes README.md.
 * Node 22, ES modules, no framework. Every card is a static SVG with CSS keyframes
 * inside it, so it animates when GitHub serves it as an <img>.
 *
 * Edit profile/config.json for content. Run: npm run render
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as simpleIcons from 'simple-icons';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CARDS_DIR = path.join(HERE, 'cards');
const DATA_FILE = path.join(HERE, 'data', 'github.json');
const AVATAR = path.join(HERE, 'avatar.jpg');
const FONTS_DIR = path.join(HERE, 'fonts');

const LOOP = 12; // seconds: build, hold, clear, rebuild

/* ------------------------------------------------------------------ theme */

// One accent, set once in config.json, drives every card in both themes: each
// theme derives its seven shades from it, so nothing picks a colour per card.
const FALLBACK_ACCENT = '#E1141A';

function makeThemes(accent) {
  const a = /^#[0-9a-fA-F]{6}$/.test(String(accent || '')) ? String(accent) : FALLBACK_ACCENT;
  const lightCard = '#FBF3EC';
  const darkCard = '#140A0B';
  return {
    light: {
      key: 'light',
      card: lightCard,
      border: '#EAD3CC',
      text: '#1E0B0C',
      muted: '#7A5E5A',
      accent: a,
      // 7 shades: 0 is the empty square, 3 the accent, 6 the deepest
      ramp: [
        mix(lightCard, a, 0.1),
        mix(lightCard, a, 0.3),
        mix(lightCard, a, 0.55),
        a,
        mix(a, '#000000', 0.15),
        mix(a, '#000000', 0.33),
        mix(a, '#000000', 0.52),
      ],
      empty: mix(lightCard, a, 0.1),
      grid: mix(lightCard, a, 0.09),
      badge: '#EAD3CC',
    },
    dark: {
      key: 'dark',
      card: darkCard,
      border: '#2E1A1C',
      text: '#FBF3EC',
      muted: '#A98F8B',
      accent: a,
      ramp: [
        mix(darkCard, a, 0.1),
        mix(darkCard, a, 0.3),
        mix(darkCard, a, 0.62),
        mix(darkCard, a, 0.8),
        a,
        mix(a, '#FFFFFF', 0.22),
        mix(a, '#FFFFFF', 0.45),
      ],
      empty: mix(darkCard, a, 0.1),
      grid: mix(darkCard, a, 0.07),
      badge: '#2E1A1C',
    },
  };
}

/* ---------------------------------------------------------------- helpers */

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const num = (n) => (Math.round(n * 100) / 100).toString();

const hexToRgb = (hex) => {
  const h = hex.replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
};
const luminance = (hex) => {
  const [r, g, b] = hexToRgb(hex).map((c) => c / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const mix = (a, b, t) => {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * t));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
};

// Brand logos are drawn in the brand colour, nudged so they stay legible on each card.
function brandFill(hex, theme) {
  const lum = luminance(hex);
  if (theme.key === 'dark' && lum < 0.2) return theme.text;
  if (theme.key === 'light' && lum > 0.62) return mix(hex, '#000000', 0.28);
  return hex;
}

// Monospace metrics: JetBrains Mono advances 0.6em per character.
const textWidth = (s, size) => String(s).length * 0.6 * size;

// greedy wrap for the monospace header line
function wrap(text, maxChars) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (!line.length) line = word;
    else if ((line + ' ' + word).length <= maxChars) line += ' ' + word;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line.length) lines.push(line);
  return lines;
}

function r(x, y, w, h, fill, rx = 0, extra = '') {
  return `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}"${rx ? ` rx="${num(rx)}"` : ''} fill="${fill}"${extra ? ' ' + extra : ''}/>`;
}

function txt(x, y, size, fill, body, opts = {}) {
  const { weight = 400, anchor = 'start', spacing = 0, opacity = 1, cls = '', style = '', fit = 0 } = opts;
  const parts = [
    `x="${num(x)}"`,
    `y="${num(y)}"`,
    `font-size="${num(size)}"`,
    `fill="${fill}"`,
    `font-weight="${weight}"`,
  ];
  if (anchor !== 'start') parts.push(`text-anchor="${anchor}"`);
  if (spacing) parts.push(`letter-spacing="${num(spacing)}"`);
  if (opacity !== 1) parts.push(`opacity="${num(opacity)}"`);
  // fit pins the string to the width the mono metrics give it, so a value that
  // gains a digit during the day cannot shove the layout around, and if the
  // webfont is ever stripped the fallback digits are pulled back onto the same
  // grid instead of drifting. true means "use this string's own mono width".
  if (fit) parts.push(`textLength="${num(fit === true ? textWidth(body, size) : fit)}" lengthAdjust="spacingAndGlyphs"`);
  if (cls) parts.push(`class="${cls}"`);
  if (style) parts.push(`style="${style}"`);
  return `<text ${parts.join(' ')}>${esc(body)}</text>`;
}

/* ------------------------------------------------------------------ fonts */

const FONT_FILES = {
  400: 'JetBrainsMono-Regular.ttf',
  500: 'JetBrainsMono-Medium.ttf',
  700: 'JetBrainsMono-Bold.ttf',
};

const fontCache = new Map();
const fontFileCache = new Map();

async function subsetFor(weight, chars) {
  const key = weight + '\u0000' + chars;
  if (fontCache.has(key)) return fontCache.get(key);
  if (!fontFileCache.has(weight)) {
    fontFileCache.set(weight, await fs.readFile(path.join(FONTS_DIR, FONT_FILES[weight])));
  }
  const woff = await subsetFont(fontFileCache.get(weight), chars, { targetFormat: 'woff2' });
  const b64 = Buffer.from(woff).toString('base64');
  fontCache.set(key, b64);
  return b64;
}

// Every card carries its own copy of the font, cut down to the letters it uses.
async function fontFaceCss(text) {
  const chars = Array.from(new Set(Array.from(text + ' '))).sort().join('');
  const weights = [400, 500, 700];
  const faces = await Promise.all(
    weights.map(async (w) => {
      const b64 = await subsetFor(w, chars);
      return `@font-face{font-family:JBM;font-style:normal;font-weight:${w};src:url(data:font/woff2;base64,${b64}) format('woff2')}`;
    })
  );
  return faces.join('');
}

/* ------------------------------------------------------- shared animation */

const BASE_CSS = `
text{font-family:JBM,ui-monospace,SFMono-Regular,Menlo,monospace}
.p{animation:pop ${LOOP}s cubic-bezier(.2,.8,.3,1) infinite both;transform-box:fill-box;transform-origin:50% 50%}
.f{animation:fade ${LOOP}s ease-out infinite both}
.fl{animation:flip ${LOOP}s cubic-bezier(.2,.8,.3,1) infinite both;transform-box:fill-box;transform-origin:50% 50%}
@keyframes pop{0%{opacity:0;transform:scale(.35)}5%{opacity:1;transform:scale(1.14)}9%{opacity:1;transform:scale(1)}87%{opacity:1;transform:scale(1)}94%{opacity:0;transform:scale(.75)}100%{opacity:0;transform:scale(.35)}}
@keyframes fade{0%{opacity:0;transform:translateY(10px)}4%{opacity:1;transform:translateY(0)}88%{opacity:1;transform:translateY(0)}95%{opacity:0;transform:translateY(0)}100%{opacity:0;transform:translateY(10px)}}
@keyframes flip{0%{opacity:0;transform:scaleY(.04)}6%{opacity:1;transform:scaleY(1.08)}10%{opacity:1;transform:scaleY(1)}87%{opacity:1;transform:scaleY(1)}94%{opacity:0;transform:scaleY(.04)}100%{opacity:0;transform:scaleY(.04)}}
@media (prefers-reduced-motion: reduce){.p,.f,.fl,.sw,.rw,.dr,.st{animation:none!important}}
`;

// The resting state of every element is its finished state, so killing the
// animation (reduced motion) leaves the completed card on screen.
function shell({ w, h, theme, title, body, defs = '', css = '', extra = '' }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<defs>${defs}</defs>
<style>${extra}${BASE_CSS}${css}</style>
<rect width="${w}" height="${h}" rx="18" fill="${theme.card}"/>
<rect x="0.75" y="0.75" width="${w - 1.5}" height="${h - 1.5}" rx="17.25" fill="none" stroke="${theme.border}" stroke-width="1.5"/>
${body}
</svg>
`;
}

function badge(x, y, label, theme) {
  const w = textWidth(label, 11) + 20;
  return (
    r(x, y, w, 22, 'none', 11, `stroke="${theme.border}" stroke-width="1"`) +
    txt(x + 10, y + 15, 11, theme.muted, label, { spacing: 1.4 })
  );
}

/* ------------------------------------------------------------- svg checks */

// Small stack-based check: well-formed tags, no scripts, no outside references.
function validateSvg(svg, name) {
  const errors = [];
  if (!svg.startsWith('<svg')) errors.push('does not start with <svg');
  if (/<script/i.test(svg)) errors.push('contains <script>');
  if (/\son[a-z]+\s*=/i.test(svg)) errors.push('contains an inline event handler');
  if (/(href|src)\s*=\s*"(?!#)/i.test(svg)) errors.push('contains an external href/src');
  if (!/viewBox="/.test(svg)) errors.push('missing viewBox');
  if (!/prefers-reduced-motion/.test(svg)) errors.push('missing reduced-motion rule');

  const stack = [];
  const tagRe = /<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  let m;
  while ((m = tagRe.exec(svg))) {
    const [, close, tag, , selfClose] = m;
    if (selfClose === '/') continue;
    if (close === '/') {
      const open = stack.pop();
      if (open !== tag) errors.push(`closing </${tag}> does not match <${open || 'none'}>`);
    } else {
      stack.push(tag);
    }
  }
  if (stack.length) errors.push(`unclosed tags: ${stack.join(', ')}`);

  // every path/rect coordinate should be a number, not "undefined" or "NaN"
  // skip the embedded font payload: base64 can spell NaN by chance
  const bad = svg.replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,').match(/.{0,60}(NaN|undefined|\[object).{0,60}/);
  if (bad) errors.push(`contains NaN/undefined in output: ${bad[0]}`);
  if (errors.length) throw new Error(`invalid SVG ${name}: ${errors.join('; ')}`);
}

/* ------------------------------------------------------------------ photo */

// The portrait is cut out and placed on the light card colour, so the grid can
// read person vs background by comparing each cell to that colour.
const PHOTO_BG = [251, 243, 236];

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const k = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += src[y * w + Math.min(w - 1, Math.max(0, x + i))];
      tmp[y * w + x] = s / k;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x];
      out[y * w + x] = s / k;
    }
  }
  return out;
}

async function photoCells(crop) {
  const { left, top, size } = crop;
  const N = 40;
  const S = N * 4; // work at 4x the grid, then average down to one value per cell
  const { data } = await sharp(AVATAR)
    .extract({ left, top, width: size, height: size })
    .resize(S, S, { fit: 'fill', kernel: 'lanczos3' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const lum = new Float32Array(S * S);
  const person = new Uint8Array(S * S);
  let mean = 0;
  for (let i = 0; i < S * S; i++) {
    const rr = data[i * 3];
    const gg = data[i * 3 + 1];
    const bb = data[i * 3 + 2];
    lum[i] = (0.2126 * rr + 0.7152 * gg + 0.0722 * bb) / 255;
    mean += lum[i];
    person[i] = Math.hypot(rr - PHOTO_BG[0], gg - PHOTO_BG[1], bb - PHOTO_BG[2]) > 11 ? 1 : 0;
  }
  mean /= S * S;

  // Local contrast keeps the eyes, brows and mouth readable once the face is
  // flattened into 40 x 40 blocks of five shades.
  const local = boxBlur(lum, S, S, 4);
  const b = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) {
    b[i] = Math.min(1, Math.max(0, lum[i] + (lum[i] - local[i]) * 1.8));
  }

  const k = S / N;
  const cells = [];
  for (let cy = 0; cy < N; cy++) {
    for (let cx = 0; cx < N; cx++) {
      let sum = 0;
      let cover = 0;
      for (let y = 0; y < k; y++) {
        for (let x = 0; x < k; x++) {
          const i = (cy * k + y) * S + (cx * k + x);
          sum += b[i];
          cover += person[i];
        }
      }
      const isPerson = cover / (k * k) > 0.34;
      // fixed window around skin and hair, so the face keeps its shape instead of
      // being stretched by whichever pixels happen to be darkest
      const v = Math.min(1, Math.max(0, (sum / (k * k) - 0.1) / 0.75));
      cells.push({ x: cx, y: cy, person: isPerson, b: v });
    }
  }

  // A rim of deeper shade around the silhouette keeps the head reading against
  // the empty squares on both cards.
  const at = (x, y) => (x < 0 || y < 0 || x >= N || y >= N ? null : cells[y * N + x]);
  for (const c of cells) {
    if (!c.person) continue;
    c.edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
      const n = at(c.x + dx, c.y + dy);
      return !n || !n.person;
    });
  }
  return cells;
}

function photoGridSvg(cells, theme, { x, y, cell, gap }) {
  const step = cell + gap;
  // cells are grouped by diagonal so the ripple delay lives on one <g> instead
  // of on every one of the 1600 squares
  const groups = new Map();
  const empties = [];
  for (const c of cells) {
    const px = x + c.x * step;
    const py = y + c.y * step;
    if (!c.person) {
      empties.push(r(px, py, cell, cell, theme.empty, cell * 0.22));
      continue;
    }
    // light card: bright pixels take the pale end of the ramp, dark pixels the deep end.
    // dark card: the shades flip, so a face still reads on a black card.
    let idx = theme.key === 'light' ? 1 + Math.round((1 - c.b) * 5) : 1 + Math.round(c.b * 5);
    if (c.edge) idx = Math.max(idx, theme.key === 'light' ? 4 : 3);
    const delay = ((c.x + c.y) * 0.012).toFixed(3);
    if (!groups.has(delay)) groups.set(delay, []);
    groups.get(delay).push(r(px, py, cell, cell, theme.ramp[Math.min(6, Math.max(1, idx))], cell * 0.22));
  }
  const animated = [...groups.entries()]
    .map(([delay, rects]) => `<g class="p" style="animation-delay:${delay}s">${rects.join('')}</g>`)
    .join('');
  return empties.join('') + animated;
}

/* ------------------------------------------------------------- pixel font */

const PIXEL = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function pixelName(text, theme, { x, y, cell, gap, seed = 7 }) {
  const letters = text.toUpperCase().split('').filter((c) => PIXEL[c]);
  const cols = letters.length * 5 + Math.max(0, letters.length - 1);
  const step = cell + gap;
  const W = cols * step - gap;
  const H = 7 * step - gap;

  // deterministic pseudo-random shades for the starting contribution graph
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };

  const base = [];
  const lit = [];
  const maskCells = [];
  for (let cx = 0; cx < cols; cx++) {
    for (let cy = 0; cy < 7; cy++) {
      const px = x + cx * step;
      const py = y + cy * step;
      const shade = theme.ramp[1 + Math.floor(rand() * 4)];
      base.push(
        r(px, py, cell, cell, shade, cell * 0.2,
          `class="rw" style="animation-delay:${(cx * 0.05).toFixed(2)}s" opacity="0"`)
      );
    }
  }
  letters.forEach((ch, li) => {
    const rows = PIXEL[ch];
    for (let cy = 0; cy < 7; cy++) {
      for (let cxi = 0; cxi < 5; cxi++) {
        if (rows[cy][cxi] !== '1') continue;
        const col = li * 6 + cxi;
        const px = x + col * step;
        const py = y + cy * step;
        const delay = (0.15 + col * 0.075).toFixed(2);
        lit.push(
          r(px, py, cell, cell, theme.ramp[6], cell * 0.2,
            `class="p" style="animation-delay:${delay}s"`)
        );
        maskCells.push(r(px, py, cell, cell, '#fff', cell * 0.2));
      }
    }
  });

  return {
    width: W,
    height: H,
    body: base.join('') + lit.join(''),
    maskId: `nm${Math.abs(seed)}`,
    mask: `<mask id="nm${Math.abs(seed)}" maskUnits="userSpaceOnUse" x="${x}" y="${y}" width="${W}" height="${H}">${maskCells.join('')}</mask>`,
    box: { x, y, w: W, h: H },
  };
}

/* ------------------------------------------------------------------ icons */

const ICONS = new Map();
for (const icon of Object.values(simpleIcons)) {
  if (icon && icon.slug) ICONS.set(icon.slug, icon);
}

function icon(slug, { x, y, size, fill }) {
  const ic = ICONS.get(slug);
  if (!ic) {
    // no simple-icons logo: draw a simple line mark instead
    return `<g fill="none" stroke="${fill}" stroke-width="1.6" stroke-linecap="round">
<rect x="${num(x + 1)}" y="${num(y + 1)}" width="${num(size - 2)}" height="${num(size - 2)}" rx="${num(size * 0.18)}"/>
<path d="M${num(x + size * 0.28)} ${num(y + size * 0.62)} L${num(x + size * 0.46)} ${num(y + size * 0.38)} L${num(x + size * 0.62)} ${num(y + size * 0.56)} L${num(x + size * 0.78)} ${num(y + size * 0.3)}"/>
</g>`;
  }
  const s = size / 24;
  return `<path d="${ic.path}" fill="${fill}" transform="translate(${num(x)} ${num(y)}) scale(${num(s)})"/>`;
}

/* --------------------------------------------------------------- data load */

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isoDay(d) {
  return d.toISOString().slice(0, 10);
}

function sampleCalendar(days = 371) {
  const rand = mulberry32(20260814);
  const out = [];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000);
    const dow = d.getUTCDay();
    let count = 0;
    const roll = rand();
    if (roll > 0.42) count = 1 + Math.floor(rand() * (dow === 0 || dow === 6 ? 3 : 6));
    // a believable run near the end so the streak card has something to show
    if (i < 9) count = Math.max(count, 2 + (9 - i) % 4);
    out.push({ date: isoDay(d), count });
  }
  return out;
}

function sampleData() {
  return {
    sample: true,
    login: 'omar-tech1',
    commits: 214,
    pullRequests: 12,
    issues: 6,
    stars: 5,
    repos: 7,
    followers: 3,
    calendar: sampleCalendar(),
    languages: [
      { name: 'CSS', color: '#663399', size: 48 },
      { name: 'JavaScript', color: '#F7DF1E', size: 31 },
      { name: 'HTML', color: '#E34F26', size: 14 },
      { name: 'TypeScript', color: '#3178C6', size: 7 },
    ],
  };
}

async function loadData() {
  try {
    const raw = JSON.parse(await fs.readFile(DATA_FILE, 'utf8'));
    if (!raw || !Array.isArray(raw.calendar)) throw new Error('no calendar');
    return { ...raw, sample: false };
  } catch {
    return sampleData();
  }
}

function streaks(calendar) {
  let best = { len: 0, start: '', end: '' };
  let cur = { len: 0, start: '', end: '' };
  for (const day of calendar) {
    if (day.count > 0) {
      if (cur.len === 0) cur.start = day.date;
      cur.len += 1;
      cur.end = day.date;
      if (cur.len > best.len) best = { ...cur };
    } else {
      cur = { len: 0, start: '', end: '' };
    }
  }
  // current streak: walk back from the last day
  let run = 0;
  for (let i = calendar.length - 1; i >= 0; i--) {
    if (calendar[i].count > 0) run += 1;
    else if (i === calendar.length - 1) continue;
    else break;
  }
  const total = calendar.reduce((a, b) => a + b.count, 0);
  return { total, best, current: run };
}

function shortDate(iso) {
  const [y, m, d] = iso.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[Number(m) - 1]} ${Number(d)}`;
}

/* ----------------------------------------------------------------- cards */

async function cardHeader(cfg, theme, cells) {
  const W = 1280;
  const H = 420;
  const photo = { x: 40, y: 26, cell: 7.4, gap: 1.9 };
  const name = pixelName(cfg.header.name, theme, { x: 520, y: 58, cell: 22, gap: 4, seed: 91 });
  const intro = wrap(cfg.header.intro || '', 68).slice(0, 2);
  const strings = [cfg.header.name, cfg.header.role, cfg.header.location, cfg.header.intro || ''];

  const defs = `<linearGradient id="sw" x1="0" y1="0" x2="1" y2="0">
<stop offset="0" stop-color="#FFFFFF" stop-opacity="0"/>
<stop offset="0.5" stop-color="#FFFFFF" stop-opacity="0.85"/>
<stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
</linearGradient>${name.mask}`;

  const css = `@keyframes rnd{0%{opacity:0}6%{opacity:.95}22%{opacity:.95}32%{opacity:0}100%{opacity:0}}
@keyframes swp{0%,16%{opacity:0;transform:translateX(-220px)}20%{opacity:.9}40%{opacity:0;transform:translateX(660px)}100%{opacity:0;transform:translateX(660px)}}
.sw{animation:swp ${LOOP}s ease-in-out infinite both}
.rw{animation:rnd ${LOOP}s ease-in-out infinite both}`;

  const locY = intro.length ? 328 + intro.length * 26 + 10 : 344;
  const body = [
    photoGridSvg(cells, theme, photo),
    name.body,
    `<g mask="url(#${name.maskId})">${r(name.box.x - 40, name.box.y, 200, name.box.h, 'url(#sw)', 0, 'class="sw" opacity="0"')}</g>`,
    txt(520, 292, 24, theme.text, cfg.header.role, { weight: 500 }),
    ...intro.map((line, i) => txt(520, 328 + i * 26, 17, theme.muted, line)),
    txt(520, locY, 15, theme.muted, cfg.header.location, { opacity: 0.85 }),
  ].join('');

  return {
    name: 'header',
    w: W,
    h: H,
    svg: shell({ w: W, h: H, theme, title: `${cfg.header.name} - ${cfg.header.role}`, body, defs, css, extra: await fontFaceCss(strings.join('')) }),
  };
}

function hashOf(text) {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 7);
}

async function cardAbout(cfg, theme) {
  const W = 1280;
  const H = 340;
  const railX = 66;
  const firstY = 118;
  const step = 58;
  const lines = cfg.about.slice(0, 4);
  const railLen = step * (lines.length - 1) + 18;

  const strings = ['git log --graph --oneline', '(HEAD -> main)', ...lines.map((l) => l.message), ...lines.map((l) => l.when)];

  const css = `@keyframes dr{0%{stroke-dashoffset:${railLen}}22%{stroke-dashoffset:0}88%{stroke-dashoffset:0}95%{stroke-dashoffset:${railLen}}100%{stroke-dashoffset:${railLen}}}
.dr{animation:dr ${LOOP}s ease-in-out infinite both}`;

  const body = [
    txt(40, 58, 16, theme.muted, '$ git log --graph --oneline', { opacity: 0.9 }),
    `<path class="dr" d="M${railX} ${firstY} L${railX} ${firstY + railLen}" stroke="${theme.border}" stroke-width="2" fill="none" stroke-dasharray="${railLen}" stroke-dashoffset="0" stroke-linecap="round"/>`,
  ];

  lines.forEach((line, i) => {
    const y = firstY + i * step;
    const delay = (0.15 + i * 0.3).toFixed(2);
    const head = i === 0;
    const parts = [
      `<circle cx="${railX}" cy="${y - 6}" r="6.5" fill="${head ? theme.ramp[4] : theme.card}" stroke="${head ? theme.ramp[4] : theme.border}" stroke-width="2" class="f" style="animation-delay:${delay}s"/>`,
      txt(railX + 26, y, 17, theme.muted, hashOf(line.message), { cls: 'f', style: `animation-delay:${delay}s` }),
    ];
    let mx = railX + 26 + textWidth(hashOf(line.message), 17) + 18;
    if (head) {
      parts.push(txt(mx, y, 17, theme.ramp[4], '(HEAD -> main)', { cls: 'f', style: `animation-delay:${delay}s` }));
      mx += textWidth('(HEAD -> main)', 17) + 18;
    }
    parts.push(txt(mx, y, 19, theme.text, line.message, { cls: 'f', style: `animation-delay:${delay}s` }));
    parts.push(txt(1240, y, 16, theme.muted, line.when, { anchor: 'end', cls: 'f', style: `animation-delay:${delay}s` }));
    body.push(parts.join(''));
  });

  return {
    name: 'about',
    w: W,
    h: H,
    svg: shell({ w: W, h: H, theme, title: 'About, as a git log', body: body.join(''), css, extra: await fontFaceCss(strings.join('')) }),
  };
}

async function cardStack(cfg, theme) {
  const W = 1280;
  const H = 340;
  const tw = 132;
  const th = 124;
  const gap = 16;
  const perRow = 8;
  const tile = mix(theme.card, theme.border, 0.5);
  const items = cfg.stack.slice(0, 16);
  const body = [];

  items.forEach((item, i) => {
    const row = Math.floor(i / perRow);
    const inRow = Math.min(perRow, items.length - row * perRow);
    const rowW = inRow * tw + (inRow - 1) * gap;
    const col = i % perRow;
    const x = (W - rowW) / 2 + col * (tw + gap);
    const y = 44 + row * (th + gap);
    const delay = (0.1 + i * 0.11).toFixed(2);
    const ic = ICONS.get(item.slug);
    const fill = ic ? brandFill('#' + ic.hex, theme) : theme.text;
    body.push(
      `<g class="fl" style="animation-delay:${delay}s">` +
        r(x, y, tw, th, tile, 14, `stroke="${theme.border}" stroke-width="1"`) +
        icon(item.slug, { x: x + (tw - 42) / 2, y: y + 24, size: 42, fill }) +
        txt(x + tw / 2, y + 96, 14, theme.text, item.name, { anchor: 'middle' }) +
        `</g>`
    );
  });

  return {
    name: 'stack',
    w: W,
    h: H,
    svg: shell({ w: W, h: H, theme, title: 'Stack', body: body.join(''), extra: await fontFaceCss(items.map((i) => i.name).join('')) }),
  };
}

async function cardStats(data, theme) {
  const W = 630;
  const H = 330;
  const rows = [
    { label: 'commits', value: data.commits ?? 0 },
    { label: 'PRs', value: data.pullRequests ?? 0 },
    { label: 'issues', value: data.issues ?? 0 },
    { label: 'stars', value: data.stars ?? 0 },
    { label: 'repos', value: data.repos ?? 0 },
  ];
  const max = Math.max(...rows.map((r0) => r0.value), 1);
  const maxBlocks = 8;
  const block = 20;
  const bh = 12;
  const bgap = 3;
  const baseline = 250;
  const body = [
    txt(32, 46, 12, theme.muted, 'STATS', { spacing: 2.4 }),
    data.sample ? badge(W - 28 - (textWidth('SAMPLE DATA', 11) + 20), 26, 'SAMPLE DATA', theme) : '',
  ];

  rows.forEach((row, i) => {
    const cx = 88.6 + i * 113.2;
    const blocks = Math.max(1, Math.round((Math.log(row.value + 1) / Math.log(max + 1)) * maxBlocks));
    const top = baseline - blocks * (bh + bgap) + bgap;
    for (let b = 0; b < blocks; b++) {
      const y = baseline - (b + 1) * (bh + bgap) + bgap;
      const delay = (0.1 + i * 0.08 + b * 0.06).toFixed(2);
      const shade = theme.ramp[Math.min(6, 2 + Math.round((b / maxBlocks) * 4))];
      body.push(r(cx - block / 2, y, block, bh, shade, 3, `class="p" style="animation-delay:${delay}s"`));
    }
    body.push(txt(cx, top - 12, 24, theme.text, String(row.value), { anchor: 'middle', weight: 700, fit: true, cls: 'f', style: 'animation-delay:0.05s' }));
    body.push(txt(cx, 282, 12, theme.muted, row.label, { anchor: 'middle' }));
  });

  return {
    name: 'stats',
    w: W,
    h: H,
    svg: shell({ w: W, h: H, theme, title: 'GitHub stats', body: body.join(''), extra: await fontFaceCss(rows.map((r0) => r0.label).join('') + 'STATSSAMPLE DATA0123456789') }),
  };
}

async function cardLanguages(data, theme) {
  const W = 630;
  const H = 330;
  const cell = 22;
  const gap = 4;
  const step = cell + gap;
  const x0 = 32;
  const y0 = 78;
  const langs = (data.languages ?? []).slice(0, 4);
  // percentages are against every language fetched, so a short legend never
  // rounds its way to 100% while leaving work out
  const total = (data.languages ?? []).reduce((a, b) => a + b.size, 0) || 1;
  const body = [
    txt(32, 46, 12, theme.muted, 'LANGUAGES', { spacing: 2.4 }),
    data.sample ? badge(W - 28 - (textWidth('SAMPLE DATA', 11) + 20), 26, 'SAMPLE DATA', theme) : '',
  ];

  // each square is 1% of the code; squares fill in language order, in shades of
  // the accent so the grid keeps the card's one colour family
  const langShade = (i) => theme.ramp[[6, 4, 2, 1][i] ?? 1];
  const squares = [];
  let acc = 0;
  for (const [i, lang] of langs.entries()) {
    const share = (lang.size / total) * 100;
    for (let k = 0; k < Math.round(share); k++) squares.push({ color: langShade(i), name: lang.name });
  }
  while (squares.length > 100) squares.pop();
  while (squares.length < 100) squares.push({ color: theme.empty, name: '' });

  squares.forEach((sq, i) => {
    const cx = i % 10;
    const cy = Math.floor(i / 10);
    const delay = (0.08 + i * 0.014).toFixed(3);
    body.push(r(x0 + cx * step, y0 + cy * step, cell, cell, sq.color, 3, `class="p" style="animation-delay:${delay}s"`));
  });

  langs.forEach((lang, i) => {
    const y = 96 + i * 40;
    body.push(r(330, y - 12, 12, 12, langShade(i), 2.5));
    body.push(txt(352, y, 15, theme.text, lang.name));
    body.push(txt(W - 32, y, 15, theme.muted, `${Math.round((lang.size / total) * 100)}%`, { anchor: 'end' }));
  });
  body.push(txt(330, 96 + langs.length * 40 + 6, 12, theme.muted, 'each square = 1%', { opacity: 0.8 }));

  return {
    name: 'languages',
    w: W,
    h: H,
    svg: shell({ w: W, h: H, theme, title: 'Languages', body: body.join(''), extra: await fontFaceCss(langs.map((l) => l.name).join('') + 'LANGUAGESeach squar e=1%SAMPLE DATA0123456789%') }),
  };
}

async function cardStreak(data, theme) {
  const W = 1280;
  const H = 340;
  const cell = 13;
  const gap = 3;
  const step = cell + gap;
  const x0 = 40;
  const y0 = 92;
  const cal = data.calendar ?? [];
  const { total, best, current } = streaks(cal);

  // pad the calendar to whole weeks, Sunday first
  const first = cal.length ? new Date(cal[0].date + 'T00:00:00Z') : new Date();
  const lead = first.getUTCDay();
  const days = [...Array(lead).fill({ pad: true }), ...cal];
  const weeks = Math.ceil(days.length / 7);

  const body = [
    txt(40, 46, 12, theme.muted, 'STREAK', { spacing: 2.4 }),
    data.sample ? badge(W - 28 - (textWidth('SAMPLE DATA', 11) + 20), 26, 'SAMPLE DATA', theme) : '',
  ];

  const shade = (n) => (n === 0 ? theme.empty : n < 3 ? theme.ramp[2] : n < 6 ? theme.ramp[4] : theme.ramp[6]);
  const bestSet = new Map();
  if (best.len) {
    const startIdx = cal.findIndex((d) => d.date === best.start);
    for (let k = 0; k < best.len; k++) bestSet.set(startIdx + k, k);
  }

  let lastMonth = -1;
  days.forEach((d, idx) => {
    if (d.pad) return;
    const cx = idx % 7;
    const cy = Math.floor(idx / 7);
    const x = x0 + cy * step;
    const y = y0 + cx * step;
    body.push(r(x, y, cell, cell, shade(d.count), 2.5));
    if (bestSet.has(idx - lead)) {
      const order = bestSet.get(idx - lead);
      body.push(r(x, y, cell, cell, theme.ramp[6], 2.5, `class="p" style="animation-delay:${(0.6 + order * 0.09).toFixed(2)}s"`));
    }
    const m = new Date(d.date + 'T00:00:00Z').getUTCMonth();
    if (m !== lastMonth && cx === 0) {
      lastMonth = m;
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      body.push(txt(x, y0 + 7 * step + 22, 12, theme.muted, months[m]));
    }
  });

  const rx = 40 + weeks * step + 60;
  const stats = [
    { label: 'total contributions', num: String(total), unit: '', note: '' },
    { label: 'current streak', num: String(current), unit: current === 1 ? 'day' : 'days', note: current ? `until ${shortDate(cal[cal.length - 1].date)}` : 'no run going' },
    { label: 'longest streak', num: String(best.len), unit: best.len === 1 ? 'day' : 'days', note: best.len ? `${shortDate(best.start)} - ${shortDate(best.end)}` : '' },
  ];
  const numFit = textWidth('0000', 26);
  stats.forEach((s, i) => {
    const y = 108 + i * 80;
    const at = `animation-delay:${(0.3 + i * 0.2).toFixed(2)}s`;
    body.push(txt(rx, y, 12, theme.muted, s.label, { spacing: 1.2 }));
    // right-aligned inside the fixed width: figures line up on the right and
    // the units sit in their own column, whatever the digit count
    body.push(txt(rx + numFit, y + 30, 26, theme.text, s.num, { anchor: 'end', weight: 700, fit: true, cls: 'f', style: at }));
    if (s.unit) body.push(txt(rx + numFit + 8, y + 30, 15, theme.muted, s.unit, { cls: 'f', style: at }));
    if (s.note) body.push(txt(rx, y + 50, 12, theme.muted, s.note, { opacity: 0.85 }));
  });

  return {
    name: 'streak',
    w: W,
    h: H,
    svg: shell({
      w: W, h: H, theme, title: 'Contribution streak',
      body: body.join(''),
      extra: await fontFaceCss('STREAKSAMPLE DATAtotal contributionscurrent streaklongest day days until no run going' + stats.map((s) => s.num + s.unit + s.note).join('') + 'JanFebMarAprMayJunJulAugSepOctNovDec0123456789 -'),
    }),
  };
}

async function cardProjectsHeading(cfg, theme) {
  const W = 1280;
  const H = 96;
  const body = [
    txt(40, 56, 22, theme.text, 'projects', { weight: 700 }),
    r(40 + textWidth('projects', 22) + 16, 40, 1, 26, theme.border),
    txt(40 + textWidth('projects', 22) + 34, 56, 15, theme.muted, `${cfg.projects.length} selected`, { opacity: 0.9 }),
  ];
  return {
    name: 'projects',
    w: W,
    h: H,
    svg: shell({ w: W, h: H, theme, title: 'Projects', body: body.join(''), extra: await fontFaceCss('projects0123456789 selected, newest first') }),
  };
}

// Services and process: the two sections borrowed from the reference site,
// rebuilt in the same square/mono language. Both are plain lists of what he
// actually does, no adjectives, no "solutions".
async function cardServices(cfg, theme) {
  const W = 1280;
  const H = 290;
  const items = cfg.services ?? [];
  const body = [
    txt(40, 52, 16, theme.muted, '$ services', { opacity: 0.9 }),
    txt(1240, 52, 14, theme.muted, 'what I build', { anchor: 'end', opacity: 0.75 }),
  ];

  items.forEach((s, i) => {
    const y = 110 + i * 50;
    const delay = `animation-delay:${(0.15 + i * 0.18).toFixed(2)}s`;
    body.push(r(40, y - 30, 1200, 1, theme.border));
    body.push(txt(40, y, 15, theme.accent, String(i + 1).padStart(2, '0'), { weight: 500, fit: true, cls: 'f', style: delay }));
    body.push(txt(100, y, 22, theme.text, s, { weight: 500, cls: 'f', style: delay }));
  });

  return {
    name: 'services',
    w: W,
    h: H,
    svg: shell({
      w: W, h: H, theme, title: `Services: ${items.join(', ')}`,
      body: body.join(''),
      extra: await fontFaceCss('$ services what I build0123456789' + items.join('')),
    }),
  };
}

async function cardProcess(cfg, theme) {
  const W = 1280;
  const H = 240;
  const steps = cfg.process ?? [];
  const n = Math.max(steps.length, 1);
  const x0 = 40;
  const x1 = 1220;
  const railY = 140;
  const railLen = x1 - x0;
  const xs = steps.map((_, i) => (n === 1 ? x0 : x0 + (i * railLen) / (n - 1)));

  // one path, drawn left to right with stroke-dashoffset; each step's number and
  // label fade in as the line reaches its node, then everything holds and resets
  const css = `@keyframes dr{0%{stroke-dashoffset:${railLen}}20%{stroke-dashoffset:0}88%{stroke-dashoffset:0}95%{stroke-dashoffset:${railLen}}100%{stroke-dashoffset:${railLen}}}
.dr{animation:dr ${LOOP}s ease-in-out infinite both}`;

  const body = [
    txt(40, 52, 16, theme.muted, '$ process', { opacity: 0.9 }),
    txt(1220, 52, 14, theme.muted, 'how a project runs', { anchor: 'end', opacity: 0.75 }),
    `<path class="dr" d="M${x0} ${railY} H${x1}" stroke="${theme.accent}" stroke-width="2" fill="none" stroke-dasharray="${railLen}" stroke-dashoffset="0" stroke-linecap="round"/>`,
  ];

  steps.forEach((s, i) => {
    const x = xs[i];
    const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
    // the line takes the first 20% of the loop to reach the last node, so each
    // node lights when the line arrives rather than on a guess
    const pop = `animation-delay:${(0.35 + i * 0.68).toFixed(2)}s`;
    const fade = `animation-delay:${(0.52 + i * 0.68).toFixed(2)}s`;
    body.push(r(x - 9, railY - 9, 18, 18, theme.card, 2, `stroke="${theme.border}" stroke-width="1.5"`));
    body.push(r(x - 5, railY - 5, 10, 10, theme.accent, 1.5, `class="p" style="${pop}"`));
    body.push(txt(x, 112, 26, theme.accent, String(i + 1).padStart(2, '0'), { weight: 700, anchor, fit: true, cls: 'f', style: fade }));
    body.push(txt(x, 178, 19, theme.text, s.label, { weight: 500, anchor, cls: 'f', style: fade }));
    body.push(txt(x, 202, 14, theme.muted, s.detail, { anchor, cls: 'f', style: fade }));
  });

  return {
    name: 'process',
    w: W,
    h: H,
    svg: shell({
      w: W, h: H, theme, title: `How a project runs: ${steps.map((s) => s.label).join(', ')}`,
      body: body.join(''),
      css,
      extra: await fontFaceCss('$ process how a project runs0123456789' + steps.map((s) => s.label + s.detail).join('')),
    }),
  };
}

async function cardProject(p, theme, index) {
  const W = 630;
  const H = 190;
  const body = [
    txt(W - 32, 42, 13, theme.muted, String(index + 1).padStart(2, '0'), { anchor: 'end', opacity: 0.7 }),
    txt(32, 60, 26, theme.text, p.name, { weight: 700 }),
    txt(32, 92, 15, theme.muted, p.description),
  ];

  let tagY = 152;
  if (p.language) {
    const dot = p.languageColor || theme.ramp[4];
    body.push(`<circle cx="38" cy="${122 - 4}" r="5" fill="${brandFill(dot, theme)}"/>`);
    body.push(txt(52, 122, 13, theme.muted, p.language));
    tagY = 164;
  }

  let tx = 32;
  for (const tag of p.tags || []) {
    const w = textWidth(tag, 12) + 22;
    body.push(r(tx, tagY - 18, w, 26, 'none', 13, `stroke="${theme.border}" stroke-width="1"`));
    body.push(txt(tx + 11, tagY, 12, theme.muted, tag));
    tx += w + 8;
  }

  return {
    name: `project-${index + 1}`,
    w: W,
    h: H,
    svg: shell({
      w: W, h: H, theme, title: `${p.name} - ${p.description}`,
      body: body.join(''),
      extra: await fontFaceCss(p.name + p.description + (p.language || '') + (p.tags || []).join('') + '0123456789'),
    }),
  };
}

async function cardLink(link, theme) {
  const W = 300;
  const H = 92;
  const body = [
    icon(link.icon, { x: 26, y: (H - 24) / 2, size: 24, fill: brandFill(theme.text, theme) }),
    txt(64, 54, 16, theme.text, link.label, { weight: 500 }),
    `<path d="M${W - 44} 40 l10 6 l-10 6" fill="none" stroke="${theme.muted}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.7"/>`,
  ];
  return {
    name: `link-${link.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    w: W,
    h: H,
    svg: shell({ w: W, h: H, theme, title: `${link.label}`, body: body.join(''), extra: await fontFaceCss(link.label) }),
  };
}

async function cardFooter(cfg, theme) {
  const W = 1280;
  const H = 140;
  const cell = 12;
  const gap = 4;
  const step = cell + gap;
  const barX = 520;
  const barY = 64;
  const n = 22;
  const body = [txt(40, 78, 20, theme.text, 'git push origin main')];
  for (let i = 0; i < n; i++) {
    body.push(r(barX + i * step, barY, cell, cell, theme.empty, 2.5));
    body.push(r(barX + i * step, barY, cell, cell, theme.ramp[4], 2.5, `class="p" style="animation-delay:${(0.1 + i * 0.055).toFixed(2)}s"`));
  }
  body.push(txt(1240, 78, 17, theme.muted, 'Everything up-to-date', { anchor: 'end', cls: 'f', style: 'animation-delay:1.5s' }));
  return {
    name: 'footer',
    w: W,
    h: H,
    svg: shell({ w: W, h: H, theme, title: 'Footer', body: body.join(''), extra: await fontFaceCss('git push origin mainEverything up-to-date') }),
  };
}

/* ------------------------------------------------------------------- readme */

function picture(base, alt, width, href) {
  const img =
    `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${base}-dark.svg">` +
    `<img src="profile/cards/${base}-light.svg" alt="${esc(alt)}" width="${width}"></picture>`;
  return href ? `<a href="${esc(href)}">${img}</a>` : img;
}

function buildReadme(cfg, names) {
  const lines = [];
  lines.push('<!-- Generated by profile/render.mjs from profile/config.json. Edit that file, not this one. -->');
  lines.push('');
  lines.push('<p align="center">');
  lines.push('  ' + picture('header', `${cfg.header.name}, ${cfg.header.role}, ${cfg.header.location}`, '100%'));
  lines.push('</p>');
  lines.push('');
  lines.push('<p align="center">');
  lines.push('  ' + picture('about', `About ${cfg.header.name}, written as a git log`, '100%'));
  lines.push('</p>');
  lines.push('');
  lines.push('<p align="center">');
  lines.push('  ' + picture('services', `Services: ${(cfg.services || []).join(', ')}`, '100%'));
  lines.push('</p>');
  lines.push('');
  lines.push('<p align="center">');
  lines.push('  ' + picture('process', `How a project runs: ${(cfg.process || []).map((p) => p.label).join(', ')}`, '100%'));
  lines.push('</p>');
  lines.push('');
  lines.push('<p align="center">');
  lines.push('  ' + picture('stack', `Stack: ${cfg.stack.map((s) => s.name).join(', ')}`, '100%'));
  lines.push('</p>');
  lines.push('');
  lines.push('<p align="center">');
  lines.push('  ' + picture('stats', 'GitHub stats', '49%'));
  lines.push('  ' + picture('languages', 'Languages by share of code', '49%'));
  lines.push('</p>');
  lines.push('');
  lines.push('<p align="center">');
  lines.push('  ' + picture('streak', 'Contribution streak for the last year', '100%'));
  lines.push('</p>');
  lines.push('');
  lines.push('<p align="center">');
  lines.push('  ' + picture('projects', 'Projects', '100%'));
  lines.push('</p>');
  lines.push('');

  for (let i = 0; i < cfg.projects.length; i += 2) {
    const pair = [cfg.projects[i], cfg.projects[i + 1]].filter(Boolean);
    lines.push('<p align="center">');
    pair.forEach((p, k) => {
      const alt = p.arabic ? `${p.name} (${p.arabic}) - ${p.description}` : `${p.name} - ${p.description}`;
      lines.push('  ' + picture(`project-${i + k + 1}`, alt, '49%', p.href || ''));
    });
    lines.push('</p>');
    lines.push('');
  }

  lines.push('<p align="center">');
  cfg.links.forEach((l) => lines.push('  ' + picture(`link-${l.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, l.label, '23%', l.href)));
  lines.push('</p>');
  lines.push('');
  lines.push('<p align="center">');
  lines.push('  ' + picture('footer', 'Everything up-to-date', '100%'));
  lines.push('</p>');
  lines.push('');
  return lines.join('\n');
}

/* ------------------------------------------------------------------ preview */

function buildPreview(cfg, cards) {
  const one = (c) =>
    `<img src="cards/${c.name}-${c.theme}.svg" width="${c.w > 700 ? 100 : c.w >= 600 ? 49 : 23}%" alt="${esc(c.alt)}">`;

  const section = (themeKey) => {
    const list = cards.filter((c) => c.theme === themeKey);
    const by = (n) => list.filter((c) => c.name === n).map(one).join('\n    ');
    const projects = list.filter((c) => c.name.startsWith('project-')).map(one).join('\n    ');
    const links = list.filter((c) => c.name.startsWith('link-')).map(one).join('\n    ');
    return `<section class="${themeKey}" id="${themeKey}">
  <h2>${themeKey}</h2>
  <div class="readme">
    <p>${by('header')}</p>
    <p>${by('about')}</p>
    <p>${by('services')}</p>
    <p>${by('process')}</p>
    <p>${by('stack')}</p>
    <p>${by('stats')}${by('languages')}</p>
    <p>${by('streak')}</p>
    <p>${by('projects')}</p>
    <p>${projects}</p>
    <p>${links}</p>
    <p>${by('footer')}</p>
  </div>
</section>`;
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(cfg.header.name)} - profile cards preview</title>
<style>
  :root{color-scheme:light dark}
  body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#8a8a8a}
  h2{margin:0;padding:10px 16px;font-size:13px;letter-spacing:.12em;text-transform:uppercase;font-weight:600}
  section.light{background:#ffffff;color:#57606a}
  section.dark{background:#0d1117;color:#8b949e}
  .readme{width:880px;max-width:100%;margin:0 auto;padding:0 0 24px}
  .readme p{margin:0 0 8px;line-height:0;text-align:center}
  .readme img{margin:0 2px 6px;vertical-align:top}
  .note{max-width:880px;margin:0 auto;padding:0 0 12px;font-size:12px;opacity:.75}
</style>
</head>
<body>
<p class="note" style="padding:12px 16px;background:#222;color:#eee;max-width:none">Local preview at GitHub's README width (880px). Open this file in a browser. Nothing here is pushed.</p>
${section('light')}
${section('dark')}
</body>
</html>
`;
}

/* --------------------------------------------------------------------- main */

async function main() {
  const cfg = JSON.parse(await fs.readFile(path.join(HERE, 'config.json'), 'utf8'));
  const data = await loadData();
  await fs.mkdir(CARDS_DIR, { recursive: true });

  const cells = await photoCells(cfg.header.photoCrop);
  const written = [];
  const cards = [];

  for (const themeKey of ['light', 'dark']) {
    const theme = makeThemes(cfg.accent)[themeKey];
    const built = [
      await cardHeader(cfg, theme, cells),
      await cardAbout(cfg, theme),
      await cardServices(cfg, theme),
      await cardProcess(cfg, theme),
      await cardStack(cfg, theme),
      await cardStats(data, theme),
      await cardLanguages(data, theme),
      await cardStreak(data, theme),
      await cardProjectsHeading(cfg, theme),
      ...(await Promise.all(cfg.projects.map((p, i) => cardProject(p, theme, i)))),
      ...(await Promise.all(cfg.links.map((l) => cardLink(l, theme)))),
      await cardFooter(cfg, theme),
    ];
    for (const card of built) {
      const file = `${card.name}-${themeKey}.svg`;
      validateSvg(card.svg, file);
      await fs.writeFile(path.join(CARDS_DIR, file), card.svg);
      written.push([file, card.svg.length]);
      cards.push({ name: card.name, theme: themeKey, w: card.w, h: card.h, alt: card.name });
    }
  }

  await fs.writeFile(path.join(ROOT, 'README.md'), buildReadme(cfg, cards));
  await fs.writeFile(path.join(HERE, 'preview.html'), buildPreview(cfg, cards));

  const total = written.reduce((a, [, n]) => a + n, 0);
  console.log(`rendered ${written.length} cards into profile/cards/ (${Math.round(total / 1024)} kB total)`);
  console.log(`data: ${data.sample ? 'sample (no profile/data/github.json yet) - cards are labelled' : 'live from profile/data/github.json'}`);
  console.log('wrote README.md and profile/preview.html');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

