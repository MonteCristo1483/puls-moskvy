#!/usr/bin/env node
// ── look-warm-tones · сколько пикселей силуэта в каждом тоне эпохи ─────────────
//
// ink-audit считает «краску» (C* ≥ 20) и кластеры (ΔE < 6), но склеивает два
// синих тона в один через теневые переходы. Здесь та же маска силуэта и тот же
// порог краски, но каждый пиксель краски относится к БЛИЖАЙШЕМУ тону эпохи —
// то есть ответ «сколько города в каждом из 4 цветов» в пикселях, а не в домах.
//
// Вход: кадры ink-audit `after/` (сборка с правкой, AUDIT_QUERY=look=next).
//   node scripts/look-warm-tones.mjs [dir]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIR = join(WEB_ROOT, "shots", "warm-city", process.argv[2] ?? "after");
const OUT = join(WEB_ROOT, "shots", "warm-city", "tones.json");

const toLin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
function lab(r, g, b) {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const X = R * 0.4124564 + G * 0.3575761 + B * 0.1804375;
  const Y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const Z = R * 0.0193339 + G * 0.119192 + B * 0.9503041;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t) / 116 + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X / 0.95047) - f(Y)), 200 * (f(Y) - f(Z / 1.08883))];
}
const dE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const luminance = (rgb) => {
  const [r, g, b] = rgb;
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
};
const contrast = (a, b) => {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const hex = (rgb) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase();

/** Токены эпох — единственный источник: `app/v3d/color-modes.ts`. */
const SRC = readFileSync(join(WEB_ROOT, "app", "v3d", "color-modes.ts"), "utf8");
const block = SRC.slice(SRC.indexOf("export const EPOCH_STEPS"), SRC.indexOf("/** Где лежит краска"));
const TONES = [...block.matchAll(/\{ key: "(\w+)", label: "([^"]+)", below: [^,]+, day: "(#\w{6})" \}/g)].map(
  (m) => ({ key: m[1], label: m[2], token: m[3], rgb: [1, 3, 5].map((i) => parseInt(m[3].slice(i, i + 2), 16)) }),
);
const PAPER_ROOF = /roofPaper: "(#\w{6})"/.exec(SRC)?.[1] ?? "#F6F3EA";
const PAPER_RGB = [1, 3, 5].map((i) => parseInt(PAPER_ROOF.slice(i, i + 2), 16));

const FRAMES = ["portrait-390x844-dpr2", "landscape-1280x720-dpr1", "block-1280x720-dpr1"];
const rows = [];
for (const name of FRAMES) {
  const scene = await sharp(join(DIR, `${name}-scene.png`)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const mask = await sharp(join(DIR, `${name}-mask.png`)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const ch = scene.info.channels, mch = mask.info.channels;
  const W = scene.info.width, H = scene.info.height;
  let cover = 0;
  const paint = TONES.map(() => ({ n: 0, r: 0, g: 0, b: 0 }));
  let paintAll = 0;
  for (let p = 0; p < W * H; p += 1) {
    const r = mask.data[p * mch] / 255, g = mask.data[p * mch + 1] / 255;
    const w = Math.min(1, r + g);
    if (w <= 0.002) continue;
    cover += w;
    if (w < 0.5) continue;
    const i = p * ch;
    const rgb = [scene.data[i], scene.data[i + 1], scene.data[i + 2]];
    const L = lab(rgb[0], rgb[1], rgb[2]);
    const C = Math.hypot(L[1], L[2]);
    if (C < 20) continue;
    paintAll += 1;
    // Ближайший тон — по измеренному пикселю, а не по токену: свет крыши/стены
    // сдвигает цвет, поэтому кандидат — «токен × 1,215» и «токен × 1,0».
    let best = 0, bestD = Infinity;
    for (let k = 0; k < TONES.length; k += 1) {
      const t = TONES[k].rgb;
      for (const gain of [1.215, 1.0, 0.55]) {
        const px = t.map((v) => Math.round(toSrgb(Math.min(1, toLin(v) * gain)) * 255));
        const d = dE(L, lab(px[0], px[1], px[2]));
        if (d < bestD) { bestD = d; best = k; }
      }
    }
    const cell = paint[best];
    cell.n += 1;
    cell.r += rgb[0]; cell.g += rgb[1]; cell.b += rgb[2];
  }
  const tones = paint.map((c, k) => {
    const rgb = c.n ? [c.r / c.n, c.g / c.n, c.b / c.n] : null;
    const L = rgb ? lab(rgb[0], rgb[1], rgb[2]) : null;
    return {
      key: TONES[k].key,
      label: TONES[k].label,
      token: TONES[k].token,
      share: (c.n / cover) * 100,
      shareOfPaint: paintAll ? (c.n / paintAll) * 100 : 0,
      px: rgb,
      pixel: rgb ? hex(rgb) : "—",
      L: L ? L[0] : null,
      C: L ? Math.hypot(L[1], L[2]) : null,
      contrastPaper: rgb ? contrast(rgb, PAPER_RGB) : null,
    };
  });
  const byL = [...tones].filter((t) => t.L !== null).sort((a, b) => b.L - a.L);
  const deltas = byL.slice(1).map((t, i) => ({ from: byL[i].key, to: t.key, dL: Math.abs(byL[i].L - t.L), dE: dE(lab(...byL[i].px), lab(...t.px)) }));
  rows.push({ frame: name, silhouettePx: Math.round(cover), paintPct: (paintAll / cover) * 100, tones, deltas });
  console.log(
    `${name}: краска ${((paintAll / cover) * 100).toFixed(2)} % силуэта\n` +
      tones.map((t) => `   ${t.label.padEnd(12)} ${t.pixel} L* ${t.L?.toFixed(1)} C* ${t.C?.toFixed(1)} · ${t.share.toFixed(2)} % силуэта (${t.shareOfPaint.toFixed(1)} % краски)`).join("\n"),
  );
  console.log(`   ΔL* по светлоте: ${deltas.map((d) => `${d.from}→${d.to} ${d.dL.toFixed(1)}`).join(" · ")}`);
}

if (!existsSync(DIR)) throw new Error(`нет кадров ${DIR}`);
writeFileSync(OUT, JSON.stringify({ dir: DIR, paper: PAPER_ROOF, frames: rows }, null, 2), "utf8");
console.log(`\n${OUT}`);
