// Generates every SVG in assets/readme/ and README.md from scripts/products.json.
// Run with `npm run build`. Fonts are subset per SVG and embedded as base64 WOFF2,
// images are downscaled and embedded as data URIs, so each SVG is self-contained.
import fs from 'node:fs/promises';
import path from 'node:path';
import * as fontkit from 'fontkit';
import subsetFont from 'subset-font';
import sharp from 'sharp';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'assets/readme');
const data = JSON.parse(await fs.readFile(path.join(ROOT, 'scripts/products.json'), 'utf8'));

// Desktop SVGs are 880 wide. Mobile variants (`-m`) are laid out for a ~340px column, which is
// what GitHub gives a README on a phone (308px at a 390px viewport); README.md swaps them in
// with a max-width <source>. `W` and `M` are switched per pass in the build loop.
const DW = 880;
const MW = 340;
const MOBILE_MAX = 640;
let W = DW;
let M = false;

// Every SVG is built once per theme; README.md swaps them with <picture> + prefers-color-scheme,
// which GitHub resolves from the viewer's GitHub theme setting.
const MINT = '#43f5ce';
const INK = '#080b0d';
const THEMES = {
  dark: {
    suffix: '', card: '#14191c', border: '#2b3337', heading: '#f8fafb',
    body: '#afb9bf', accent: MINT, subtle: '#102824',
  },
  light: {
    suffix: '-light', card: '#ffffff', border: '#dce3e6', heading: '#101618',
    body: '#58636a', accent: '#006f60', subtle: '#ddfaf4',
  },
};
let C = THEMES.dark;

// ---------- fonts ----------

const fs_ = (pkg, file) => path.join(ROOT, 'node_modules/@fontsource', pkg, 'files', file);
const FONT_FILES = {
  inter700: fs_('inter', 'inter-latin-700-normal.woff2'),
  mono: fs_('jetbrains-mono', 'jetbrains-mono-latin-400-normal.woff2'),
  // Inter comes from local OTFs because the fontsource latin subset lacks → and ↗
  inter400: path.join(ROOT, 'scripts/fonts/Inter-Regular.otf'),
  inter500: path.join(ROOT, 'scripts/fonts/Inter-Medium.otf'),
  inter600: path.join(ROOT, 'scripts/fonts/Inter-SemiBold.otf'),
};
const FONTS = {};
for (const [key, file] of Object.entries(FONT_FILES)) {
  const buf = await fs.readFile(file);
  FONTS[key] = { buf, font: fontkit.create(buf) };
}

const family = key => `f-${key}`;
const em = (key, size) => size / FONTS[key].font.unitsPerEm;

// Advance widths per character (ligatures off so glyphs map 1:1 to chars), plus CSS letter-spacing.
function advances(key, size, str, ls = 0) {
  const run = FONTS[key].font.layout(str, { liga: false, clig: false, calt: false });
  if (run.positions.length !== [...str].length) throw new Error(`glyph/char mismatch in "${str}"`);
  return run.positions.map(p => p.xAdvance * em(key, size) + ls);
}
const measure = (key, size, str, ls = 0) => advances(key, size, str, ls).reduce((a, b) => a + b, 0);

// CSS `line-height: normal`
function normalLH(key, size) {
  const f = FONTS[key].font;
  return (f.ascent - f.descent + f.lineGap) * em(key, size);
}
// Baseline of a line box of height `lh` whose top is at `top`
function baseline(key, size, top, lh = normalLH(key, size)) {
  const f = FONTS[key].font;
  const content = (f.ascent - f.descent) * em(key, size);
  return top + (lh - content) / 2 + f.ascent * em(key, size);
}

function wrap(key, size, text, maxW) {
  const lines = [];
  let cur = '';
  for (const word of text.split(' ')) {
    const next = cur ? `${cur} ${word}` : word;
    if (cur && measure(key, size, next) > maxW) {
      lines.push(cur);
      cur = word;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

// ---------- svg document ----------

const n2 = n => +n.toFixed(2);
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

class Doc {
  constructor(w, h = 0) {
    this.w = w;
    this.h = h;
    this.chars = new Map();
    this.defs = [];
    this.css = [];
    this.body = [];
    this.n = 0;
  }
  id(prefix = 'i') {
    return `${prefix}${this.n++}`;
  }
  use(key, str) {
    if (!this.chars.has(key)) this.chars.set(key, new Set(' '));
    for (const c of str) this.chars.get(key).add(c);
  }
  text(key, size, str, x, y, { fill = C.heading, ls = 0, attrs = '' } = {}) {
    this.use(key, str);
    const spacing = ls ? ` letter-spacing="${n2(ls)}"` : '';
    return `<text x="${n2(x)}" y="${n2(y)}" font-family="${family(key)}" font-size="${size}" fill="${fill}"${spacing}${attrs}>${esc(str)}</text>`;
  }
  add(...parts) {
    this.body.push(...parts);
  }
  async render() {
    const faces = [];
    for (const [key, set] of this.chars) {
      const woff2 = await subsetFont(FONTS[key].buf, [...set].join(''), { targetFormat: 'woff2' });
      faces.push(`@font-face{font-family:${family(key)};src:url(data:font/woff2;base64,${woff2.toString('base64')}) format('woff2')}`);
    }
    const style = `<style>${[...faces, ...this.css].join('')}</style>`;
    const h = Math.ceil(this.h);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${h}" viewBox="0 0 ${this.w} ${h}">${style}<defs>${this.defs.join('')}</defs>${this.body.join('')}</svg>\n`;
  }
}

const rect = (x, y, w, h, r, attrs) => `<rect x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}" rx="${n2(r)}" ${attrs}/>`;
// 1px stroke drawn inside the box, like a CSS border
const border = (x, y, w, h, r, color) => rect(x + 0.5, y + 0.5, w - 1, h - 1, Math.max(r - 0.5, 0), `fill="none" stroke="${color}"`);

const imageCache = new Map();
async function imageURI(file, w, h, { format = 'png', position = 'top' } = {}) {
  const k = `${file}|${w}|${h}|${format}`;
  if (imageCache.has(k)) return imageCache.get(k);
  // 2x for retina; cover-cropped here so the SVG needs no preserveAspectRatio tricks
  let img = sharp(path.join(ROOT, file), { density: 300 }).resize(Math.round(w * 2), Math.round(h * 2), { fit: 'cover', position });
  img = format === 'webp' ? img.webp({ quality: 82 }) : img.png({ palette: true, quality: 92, compressionLevel: 9 });
  const uri = `data:image/${format};base64,${(await img.toBuffer()).toString('base64')}`;
  imageCache.set(k, uri);
  return uri;
}

async function image(doc, file, x, y, w, h, r, opts) {
  const clip = doc.id('c');
  doc.defs.push(`<clipPath id="${clip}">${rect(x, y, w, h, r, '')}</clipPath>`);
  return `<image href="${await imageURI(file, w, h, opts)}" x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}" clip-path="url(#${clip})"/>`;
}

// Rounded card with every child clipped to its corners
function cardFrame(doc, w, h, r, fill, inner, stroke = C.border) {
  const clip = doc.id('card');
  doc.defs.push(`<clipPath id="${clip}">${rect(0, 0, w, h, r, '')}</clipPath>`);
  return `<g clip-path="url(#${clip})">${rect(0, 0, w, h, r, `fill="${fill}"`)}${inner}</g>${border(0, 0, w, h, r, stroke)}`;
}

// Ellipse glow equivalent to CSS radial-gradient(ellipse rx ry at cx cy, color, transparent 70%)
function glow(doc, w, h, { cx, cy, rx, ry, color, alpha }) {
  const id = doc.id('g');
  doc.defs.push(
    `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(${n2(cx * w)} ${n2(cy * h)}) scale(${n2(rx * w)} ${n2(ry * h)})">` +
      `<stop offset="0" stop-color="${color}" stop-opacity="${alpha}"/><stop offset=".7" stop-color="${color}" stop-opacity="0"/></radialGradient>`,
  );
  return `<rect width="${w}" height="${n2(h)}" fill="url(#${id})"/>`;
}

const SITE = 'https://www.idevtim.com';
const { products } = data;
const pitch = 'I’m Timothy Murphy, a full-stack developer with 15+ years of experience.';
const offers = [
  { title: 'Your app, built', prefix: 'in ', highlight: '48 hours.',
    body: 'For $2,500, I’ll deliver your app with a working demo and the full source code.' },
  { title: 'Your website,', prefix: 'built ', highlight: 'to sell.',
    body: 'For $1,500, I’ll build a responsive homepage designed to win clients.' },
];
const bio = [
  'I built the trade-in platform at ItsWorthMore.com. As COO, I also run the operation that uses it. I know how much a single extra step can cost when your team repeats it all day.',
  'When you hire me, you work directly with me. We’ll pick the first thing your users need to do and build it so they can try it.',
];

function title(doc, text, x, y, size, fill = C.heading) {
  return doc.text('inter700', size, text, x, y, { fill, ls: -size * .055 });
}

function lines(doc, text, x, y, width, size, spacing, fill = C.body) {
  return wrap('inter400', size, text, width)
    .map((line, index) => doc.text('inter400', size, line, x, y + spacing * index, { fill })).join('');
}

function arrow(x, y, color, size = 16) {
  return `<path d="M3 13 13 3M3 3h10v10" transform="translate(${x} ${y}) scale(${size / 16})" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`;
}

function action(doc, label, x, y, fill, color, h = 44) {
  const width = measure('inter600', 15, label) + 66;
  return rect(x, y, width, h, 11, `fill="${fill}"`)
    + doc.text('inter600', 15, label, x + 19, baseline('inter600', 15, y, h), { fill: color })
    + arrow(x + width - 36, y + h / 2 - 9, color, 18);
}

function grid(doc, w, h, color, opacity, step) {
  const id = doc.id('grid');
  doc.defs.push(`<pattern id="${id}" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><path d="M0 ${step}V0H${step}" fill="none" stroke="${color}" stroke-width="1.5"/></pattern>`);
  return rect(0, 0, w, h, 0, `fill="url(#${id})" opacity="${opacity}"`);
}

async function hero() {
  const h = M ? 554 : 448;
  const doc = new Doc(W, h);
  const pad = M ? 22 : 38;
  const size = M ? 43 : 65;
  const y = M ? 122 : 159;
  const bodySize = M ? 15 : 17;
  const lh = M ? 22 : 26;
  const textWidth = M ? W - 2 * pad : 423;
  const actionY = M ? 297 : 364;
  const art = M ? 208 : 384;
  const artX = M ? (W - art) / 2 : W - art - 8;
  const artY = M ? 340 : 53;
  const brandY = M ? 45 : 53;
  const brandSpacing = -22 * .03;
  const timX = pad + 41 + measure('inter700', 22, 'iDEV', brandSpacing);
  const parts = [
    glow(doc, W, h, { cx: .79, cy: M ? .86 : .55, rx: .86, ry: .91, color: MINT, alpha: .12 }),
    grid(doc, W, h, MINT, .055, M ? 35 : 49),
    `<g class="knot">${await image(doc, 'assets/trefoil.webp', artX, artY, art, art, 0)}</g>`,
    await image(doc, 'assets/logo.svg', pad, M ? 21 : 29, 32, 32, 0),
    doc.text('inter700', 22, 'iDEV', pad + 41, brandY, { fill: '#fff', ls: brandSpacing }),
    doc.text('inter700', 22, 'Tim', timX, brandY, { fill: MINT, ls: brandSpacing }),
  ];
  const status = M ? 'Available' : 'Available for new projects';
  const sx = W - pad - measure('inter500', 13, status);
  const sy = M ? 37 : 45;
  parts.push(
    `<circle cx="${sx - 13}" cy="${sy}" r="8" fill="${MINT}" opacity=".12"/><circle cx="${sx - 13}" cy="${sy}" r="4" fill="${MINT}"/>`,
    doc.text('inter500', 13, status, sx, sy + 5, { fill: '#d2dbde' }),
  );

  // GitHub displays each SVG as an image. Keep the first offer visible without animations.
  doc.css.push(`
    .website{opacity:0}
    @media (prefers-reduced-motion:no-preference) {
      .knot{transform-origin:${artX + art / 2}px ${artY + art / 2}px;animation:float 9s ease-in-out infinite}
      .app{animation:offer 16s infinite}
      .website{animation:offer 16s -8s infinite}
      @keyframes float{50%{transform:translateY(-7px) rotate(9deg)}}
      @keyframes offer{0%,46%,100%{opacity:1}48%,98%{opacity:0}}
    }`);
  offers.forEach(({ title: first, prefix, highlight, body }, i) => {
    const second = y + size;
    const split = pad + measure('inter700', size, prefix, -size * .055) + size * .05;
    const description = pitch + ' ' + body;
    const textY = second + (M ? 34 : 42);
    const lastLine = textY + (wrap('inter400', bodySize, description, textWidth).length - 1) * lh;
    if (lastLine > actionY - 18) throw new Error(`Offer exceeds the ${W}px hero layout: ${body}`);
    parts.push(`<g class="${i ? 'website' : 'app'}">`,
      title(doc, first, pad, y, size, '#fff'),
      title(doc, prefix.trim(), pad, second, size, '#fff'),
      title(doc, highlight, split, second, size, MINT),
      lines(doc, description, pad, textY, textWidth, bodySize, lh, '#bcc5cb'),
      '</g>');
  });
  parts.push(action(doc, 'Start a project', pad, actionY, MINT, INK));
  doc.add(cardFrame(doc, W, h, 20, INK, parts.join(''), '#222d30'));
  return doc;
}

const buttons = [
  ['book', 'Book a call', SITE + '/book'],
  ['services', 'Services', SITE + '/services'],
  ['linkedin', 'LinkedIn', 'https://linkedin.com/in/idevtim'],
  ['x', 'X / iDEVTim', 'https://x.com/idevtim'],
];

function button(label) {
  // Allow the links to wrap into two evenly spaced columns on a phone.
  const width = 114;
  const doc = new Doc(width, 48);
  const x = (width - measure('inter600', 13, label) - 21) / 2;
  doc.add('<g transform="translate(0 3)">', cardFrame(doc, width, 42, 10, C.card,
    doc.text('inter600', 13, label, x, baseline('inter600', 13, 0, 42)) + arrow(width - x - 16, 13, C.accent)), '</g>');
  return doc;
}

function header(label, note = '') {
  const doc = new Doc(W, M ? 60 : 78);
  doc.add(title(doc, label, 0, doc.h - 10, M ? 29 : 40));
  if (note) doc.add(doc.text('mono', M ? 11 : 13, note, W - 1, doc.h - 12, { fill: C.accent, attrs: ' text-anchor="end"' }));
  return doc;
}

async function featured(p) {
  const { shot, tint, kicker, desc, tags } = p.featured;
  const cover = M ? W : 412;
  const area = M ? 188 : 0;
  const x = M ? 22 : cover + 30;
  const width = W - x - (M ? 22 : 30);
  const top = area + 25;
  const size = M ? 15 : 16;
  const lh = M ? 22 : 24;
  const count = wrap('inter400', size, desc, width).length;
  const bottom = top + 96 + count * lh;
  const h = bottom + 60;
  const doc = new Doc(W, h);
  const coverH = M ? area : h;
  const inset = Math.round(cover * .08);
  const shotW = cover - inset * 2;
  const metadata = await sharp(path.join(ROOT, shot)).metadata();
  const shotH = Math.round(shotW * metadata.height / metadata.width);
  const shotY = M ? inset : Math.max(inset, (coverH - shotH) / 2);
  doc.defs.push(
    `<linearGradient id="tint" x2="1" y2="1"><stop stop-color="white" stop-opacity=".6"/><stop offset="1" stop-color="white" stop-opacity="0"/></linearGradient>`,
    `<clipPath id="cover">${rect(0, 0, cover, coverH, 0, '')}</clipPath>`,
    '<filter id="shadow" x="-25%" width="150%" y="-25%" height="160%"><feDropShadow dx="0" dy="9" stdDeviation="12" flood-color="#061d23" flood-opacity=".26"/></filter>',
  );
  const parts = [
    '<g clip-path="url(#cover)">',
    rect(0, 0, cover, coverH, 0, `fill="${tint}"`),
    rect(0, 0, cover, coverH, 0, 'fill="url(#tint)"'),
    grid(doc, cover, coverH, '#fff', .16, 32),
    '<g filter="url(#shadow)">',
    await image(doc, shot, inset, shotY, shotW, shotH, 8),
    '</g></g>',
    await image(doc, p.icon, x, top, 40, 40, 10),
    title(doc, p.name, x + 52, top + 30, 28),
    doc.text('inter600', 14, kicker, x, top + 67, { fill: C.accent }),
    lines(doc, desc, x, top + 97, width, size, lh),
    rect(x, bottom, width, 1, 0, `fill="${C.border}"`),
    doc.text('inter600', 14, 'Explore project', x, bottom + 35),
    arrow(x + 110, bottom + 21, C.accent, 17),
  ];
  if (!M) parts.push(doc.text('mono', 11, tags.join(' / '), W - 30, bottom + 34, { fill: C.body, attrs: ' text-anchor="end"' }));
  doc.add(cardFrame(doc, W, h, 18, C.card, parts.join('')));
  return doc;
}

const directory = [
  ...products,
  { slug: 'apps', name: 'All apps', url: SITE + '/apps', category: 'Browse the directory', desc: 'Explore the app directory' },
  { slug: 'repos', name: 'Repositories', url: 'https://github.com/idevtim?tab=repositories', category: 'View source on GitHub', desc: 'See my GitHub repositories' },
];

async function card(p) {
  const w = M ? 106 : 280;
  const h = M ? 114 : 90;
  const doc = new Doc(w, h);
  const x = M ? 33 : 17;
  const y = M ? 16 : 24;
  const icon = p.icon ? await image(doc, p.icon, x, y, 40, 40, 10)
    : rect(x, y, 40, 40, 10, `fill="${C.subtle}"`)
      + `<g transform="translate(${x + 8} ${y + 8})" stroke="${C.accent}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none">`
      + (p.slug === 'apps' ? [2, 14].flatMap(i => [2, 14].map(j => rect(i, j, 8, 8, 2, ''))).join('')
        : '<path d="m7 6-5 6 5 6m10-12 5 6-5 6M14 3l-4 18"/>') + '</g>';
  const parts = [icon];
  if (M) {
    const center = ' text-anchor="middle"';
    const name = p.name.replace('.com', '');
    const size = Math.min(13, 94 / measure('inter600', 1, name));
    parts.push(doc.text('inter600', size, name, w / 2, 78, { attrs: center }),
      doc.text('inter500', 11, p.status || p.platform || 'View all ↗', w / 2, 96, { attrs: center, fill: p.status || !p.icon ? C.accent : C.body }));
  } else {
    parts.push(doc.text('inter600', 17, p.name, 70, 39, { ls: -.45 }),
      doc.text('inter400', 14, p.status || p.category, 70, 62, { fill: p.status ? C.accent : C.body }),
      arrow(w - 33, 36, C.accent, 17));
  }
  doc.add(cardFrame(doc, w, h, 14, C.card, parts.join('')));
  return doc;
}

async function about() {
  const pad = M ? 21 : 29;
  const photo = M ? 65 : 220;
  const x = M ? pad : photo + 2 * pad;
  const width = W - x - pad;
  const size = M ? 15 : 17;
  const lh = M ? 23 : 26;
  const doc = new Doc(W);
  const parts = [
    await image(doc, 'assets/profile.webp', pad, pad, photo, photo, M ? 14 : 20, { format: 'webp', position: 'centre' }),
    title(doc, 'Timothy Murphy', M ? pad + photo + 14 : x, M ? 50 : 56, M ? 24 : 32),
    doc.text('inter600', 14, 'Full-stack developer', M ? pad + photo + 14 : x, M ? 73 : 81, { fill: C.accent }),
  ];
  let y = M ? 120 : 117;
  for (const paragraph of bio) {
    parts.push(lines(doc, paragraph, x, y, width, size, lh));
    y += wrap('inter400', size, paragraph, width).length * lh + 12;
  }
  doc.h = y - lh - 12 + pad + 6;
  doc.add(cardFrame(doc, W, doc.h, 18, C.card, parts.join('')));
  return doc;
}

function stack() {
  const cols = M ? 3 : 5;
  const gap = M ? 8 : 12;
  const w = (W + gap) / cols - gap;
  const h = M ? 76 : 60;
  const doc = new Doc(W, Math.ceil(data.technologies.length / cols) * (h + gap) - gap);
  data.technologies.forEach((tech, i) => {
    const x = (i % cols) * (w + gap);
    const y = Math.floor(i / cols) * (h + gap);
    const fill = C === THEMES.light && tech.color === '#9FEAF9' ? '#47848F' : tech.color;
    doc.add(
      rect(x, y, w, h, 12, `fill="${C.card}"`), border(x, y, w, h, 12, C.border),
      `<path d="${tech.svg}" fill="${fill}" transform="translate(${n2(x + (M ? w / 2 - 12 : 17))} ${y + (M ? 13 : 18)})"/>`,
      doc.text('inter500', M ? 12 : 14, tech.name, x + (M ? w / 2 : 52), y + (M ? 60 : 35), { attrs: M ? ' text-anchor="middle"' : '' }),
    );
  });
  return doc;
}

function footer() {
  const h = M ? 206 : 310;
  const doc = new Doc(W, h);
  const pad = M ? 19 : 34;
  const size = (W - 2 * pad) / measure('inter700', 1, 'iDEVTim', -.055);
  const split = pad + measure('inter700', size, 'iDEV', -size * .055);
  doc.defs.push(
    `<linearGradient id="silver" x2="0" y2="1"><stop stop-color="#f8fafb"/><stop offset="1" stop-color="#435053"/></linearGradient>`,
    `<linearGradient id="mint" x2="0" y2="1"><stop stop-color="${MINT}"/><stop offset="1" stop-color="#0a554c"/></linearGradient>`,
  );
  doc.add(cardFrame(doc, W, h, 18, INK, [
    glow(doc, W, h, { cx: .82, cy: .78, rx: .85, ry: .97, color: MINT, alpha: .1 }),
    title(doc, 'What are you building?', pad, M ? 41 : 61, M ? 26 : 36, '#fff'),
    action(doc, 'Start a project', M ? pad : W - pad - 169, M ? 61 : 27, MINT, INK),
    title(doc, 'iDEV', pad, h - pad, size, 'url(#silver)'),
    title(doc, 'Tim', split, h - pad, size, 'url(#mint)'),
  ].join(''), '#222d30'));
  return doc;
}

// ---------- readme ----------

function readme(products) {
  // Dark SVG by default, light variant when the viewer's GitHub theme is light, and a mobile pair
  // below MOBILE_MAX. Source order and spelling matter because of GitHub's <themed-picture> script:
  // when the viewer picks a fixed GitHub theme, it overwrites the whole `media` of any source that
  // matches "prefers-color-scheme: light" (with a space) to always/never match, dropping any width
  // condition. So the mobile sources come first and write "prefers-color-scheme:light" with no
  // space, which the script leaves alone. Trade-off: on a phone, a viewer with a fixed GitHub theme
  // that differs from their OS theme gets the OS-theme mobile art. With GitHub's "sync with system"
  // setting the two always agree.
  const light = f => f.replace('.svg', '-light.svg');
  const img = (file, alt, attrs = 'width="100%"', mobile = file.replace('.svg', '-m.svg')) => {
    const m = mobile
      ? `<source media="(max-width: ${MOBILE_MAX}px) and (prefers-color-scheme:light)" srcset="assets/readme/${light(mobile)}">` +
        `<source media="(max-width: ${MOBILE_MAX}px)" srcset="assets/readme/${mobile}">`
      : '';
    return `<picture>${m}<source media="(prefers-color-scheme: light)" srcset="assets/readme/${light(file)}"><img src="assets/readme/${file}" ${attrs} alt="${esc(alt)}"/></picture>`;
  };
  const streak = 'https://streak-stats.demolab.com?user=idevtim&hide_border=true';
  const streakDark = `${streak}&theme=dark&background=0D1117&ring=43F5CE&fire=43F5CE&currStreakLabel=43F5CE&sideLabels=A1A1AA&dates=71717A`;
  const streakLight = `${streak}&background=FFFFFF&stroke=E4E4E7&ring=0F766E&fire=0F766E&currStreakNum=18181B&sideNums=18181B&currStreakLabel=0F766E&sideLabels=52525B&dates=71717A`;
  const link = (url, inner) => `<a href="${esc(url)}">${inner}</a>`;
  const featuredList = products.filter(p => p.featured);
  const rows = [];
  for (let i = 0; i < directory.length; i += 3) rows.push(directory.slice(i, i + 3));
  // The Mac apps in idevtim/homebrew-tap. Plain text, not an SVG, so the commands can be copied.
  const casks = products.filter(p => p.cask);
  const caskW = Math.max(...casks.map(p => p.cask.length));
  const brew = casks.length
    ? `<details>
<summary>Install the Mac apps with Homebrew</summary>

\`\`\`sh
${casks.map(p => `brew install --cask idevtim/tap/${p.cask.padEnd(caskW)}  # ${p.name}`).join('\n')}
\`\`\`

Each one updates itself afterwards. Casks live in [idevtim/homebrew-tap](https://github.com/idevtim/homebrew-tap).
</details>

`
    : '';

  const project = SITE + '/#contact-form';
  return `<!-- Generated by scripts/build-readme-svgs.mjs from scripts/products.json. Edit those and run \`npm run build\`. -->

${link(project, img('hero.svg', `iDEVTim · ${pitch} Your app, built in 48 hours. ${offers.map(o => o.body).join(' ')} Start a project.`))}

<p align="center">
${buttons.map(([id, label, url]) => `  ${link(url, img(`btn-${id}.svg`, label, 'height="48"', null))}`).join('\n')}
</p>

${img('h-featured.svg', 'Featured work')}

${featuredList.map(p => link(`${SITE}/apps/${p.slug}`, img(`featured-${p.slug}.svg`, `${p.name} · ${p.featured.kicker}. ${p.featured.desc} Explore project.`))).join('\n\n')}

${img('h-everything.svg', `Project catalog · ${products.length} products`)}

${rows.map(r => `<p align="center">\n${r.map(p => `  ${link(p.url, img(`card-${p.slug}.svg`, `${p.name}${p.platform ? ` (${p.platform}${p.status ? `, ${p.status.toLowerCase()}` : ''})` : ''} · ${p.desc}`, 'width="32%"', `tile-${p.slug}.svg`))}`).join('\n')}\n</p>`).join('\n\n')}

${brew}${img('h-about.svg', 'About me')}

${img('about.svg', `Timothy Murphy, full-stack developer. ${bio.join(' ')}`)}

${img('h-stack.svg', 'What I build with')}

${img('stack.svg', data.technologies.map(t => t.name).join(', '))}

<details>
<summary>GitHub streak</summary>

<p align="center"><picture><source media="(prefers-color-scheme: light)" srcset="${esc(streakLight)}"><img src="${esc(streakDark)}" height="180" alt="GitHub Streak"/></picture></p>
</details>

${link(project, img('footer.svg', 'What are you building? Start a project with iDEVTim.'))}
`;
}

// ---------- build ----------

await fs.mkdir(OUT, { recursive: true });
let total = 0;
async function save(name, doc) {
  const svg = await doc.render();
  await fs.writeFile(path.join(OUT, name + C.suffix + '.svg'), svg);
  total += Buffer.byteLength(svg);
}

for (C of Object.values(THEMES)) {
  for (const [id, label] of buttons) await save(`btn-${id}`, button(label));
  for (M of [false, true]) {
    W = M ? MW : DW;
    const write = (name, doc) => save(name + (M ? '-m' : ''), doc);
    await write('hero', await hero());
    await write('h-featured', header('Featured work'));
    await write('h-everything', header('Project catalog', `${products.length} products`));
    await write('h-about', header('About me'));
    await write('about', await about());
    await write('h-stack', header('What I build with'));
    await write('stack', stack());
    await write('footer', footer());
    for (const p of directory) {
      if (p.featured) await write(`featured-${p.slug}`, await featured(p));
      await save(`${M ? 'tile' : 'card'}-${p.slug}`, await card(p));
    }
  }
}

await fs.writeFile(path.join(ROOT, 'README.md'), readme(products));
console.log(`Generated README.md and ${(total / 1024).toFixed(1)} KB of profile artwork.`);
