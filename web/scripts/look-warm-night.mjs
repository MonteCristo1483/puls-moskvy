#!/usr/bin/env node
// ── look-warm-night · ночной кадр `?look=next`: 4 тона эпох различимы? ────────
//
// Проверка требования: ночью краска не должна превращаться в кашу. Снимаем кадр
// `?scene=3d&t=22:00&look=next` (headed Chromium, та же камера, что кадры
// продукта), затем классифицируем пиксели по тонам: шейдер ночью у краски
// выводит toSrgb(токен × uNightPaint), поэтому ожидаемый пиксель считается, а не
// подбирается. Окна ночью светятся и тоже дают насыщенные пиксели — они
// отсекаются окном светлоты ±14 вокруг ожидаемого L* (свечение L* ≈ 70+).
//
//   node scripts/serve-test.mjs "<abs web>/.serve-warm" 8820
//   node scripts/look-warm-night.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import { readFileSync } from "node:fs";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots", "warm-city");
const BASE = process.env.LOOK_BASE ?? "http://127.0.0.1:8820";
const QUERY = process.env.LOOK_QUERY ?? "look=next";
const NIGHT_PAINT = 0.9; // uNightPaint в materials.ts

const toLin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
function labOf(rgb) {
  const R = toLin(rgb[0]), G = toLin(rgb[1]), B = toLin(rgb[2]);
  const X = R * 0.4124564 + G * 0.3575761 + B * 0.1804375;
  const Y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const Z = R * 0.0193339 + G * 0.119192 + B * 0.9503041;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t) / 116 + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X / 0.95047) - f(Y)), 200 * (f(Y) - f(Z / 1.08883))];
}
const dE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const luminance = (rgb) => 0.2126 * toLin(rgb[0]) + 0.7152 * toLin(rgb[1]) + 0.0722 * toLin(rgb[2]);
const contrast = (a, b) => {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const hex = (rgb) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase();

/* Токены эпох — из того же единственного источника, что и сцена. */
const SRC = readFileSync(join(WEB_ROOT, "app", "v3d", "color-modes.ts"), "utf8");
const block = SRC.slice(SRC.indexOf("export const EPOCH_STEPS"), SRC.indexOf("/** Где лежит краска"));
const TONES = [...block.matchAll(/\{ key: "(\w+)", label: "([^"]+)", below: [^,]+, day: "(#\w{6})" \}/g)].map(
  (m) => ({ key: m[1], label: m[2], token: m[3], rgb: [1, 3, 5].map((i) => parseInt(m[3].slice(i, i + 2), 16)) }),
);
const PAPER_TOKEN = /roofPaper: "(#\w{6})"/.exec(SRC)?.[1] ?? "#F6F3EA";
const PAPER_RGB = [1, 3, 5].map((i) => parseInt(PAPER_TOKEN.slice(i, i + 2), 16));

/** Ожидаемый ночной пиксель: toSrgb(токен_линейный × uNightPaint). */
const nightPixel = (rgb) =>
  rgb.map((v) => Math.round(Math.min(1, toLin(v) * NIGHT_PAINT) * 255 < 0 ? 0 : toSrgb(Math.min(1, toLin(v) * NIGHT_PAINT)) * 255));
const EXPECTED = TONES.map((t) => {
  const px = nightPixel(t.rgb);
  const L = labOf(px);
  return { ...t, px, L: L[0], C: Math.hypot(L[1], L[2]) };
});

const FRAMES = [
  { name: "night-landscape-1280x720-dpr1", width: 1280, height: 720, dpr: 1 },
  { name: "night-portrait-390x844-dpr2", width: 390, height: 844, dpr: 2 },
];

mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({
  headless: false,
  args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
});
const report = { query: QUERY, nightPaint: NIGHT_PAINT, frames: [], expected: EXPECTED.map((e) => ({ key: e.key, label: e.label, token: e.token, pixel: hex(e.px), L: e.L, C: e.C })) };
try {
  for (const frame of FRAMES) {
    const context = await browser.newContext({ viewport: { width: frame.width, height: frame.height }, deviceScaleFactor: frame.dpr });
    const page = await context.newPage();
    await page.goto(`${BASE}/puls-moskvy/v2/app/?scene=3d&t=22:00&${QUERY}`, { waitUntil: "load" });
    await page.waitForFunction(() => Boolean(window.__v2Scene3d?.ready), { timeout: 120_000 });
    await page.evaluate(() => window.__v2Scene3d.waitForStream(180_000));
    await page.waitForFunction(() => {
      const s = window.__v2Scene3d.snapshot();
      return Number(s.buildings) > 0 && Number(s.tiles) > 0;
    }, { timeout: 120_000 });
    await page.waitForFunction(() => window.__v2Scene3d.currentView().settled === true, { timeout: 60_000 });
    await page.addStyleTag({
      content:
        ".v2app-hazard, .v2app-bar, .v2app-legend, .v2app-dock, .v2app-timeline, .v2app-search, .maplibregl-ctrl-top-right { display:none !important; } .v2app { grid-template-rows: minmax(0,1fr) !important; } .v2app-stage { grid-row:1 !important; }",
    });
    await page.waitForTimeout(1200);
    const file = `${frame.name}.png`;
    await page.screenshot({ path: join(SHOTS, file) });
    await context.close();

    const { data, info } = await sharp(join(SHOTS, file)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const ch = info.channels;
    const W = info.width, H = info.height;
    const acc = TONES.map(() => ({ n: 0, r: 0, g: 0, b: 0 }));
    const neutral = new Map();
    for (let p = 0; p < W * H; p += 1) {
      const i = p * ch;
      const rgb = [data[i], data[i + 1], data[i + 2]];
      const L = labOf(rgb);
      const C = Math.hypot(L[1], L[2]);
      if (C <= 6) {
        // Ночная бумага: самый частый нейтральный тон кадра в тёмном диапазоне.
        if (L[0] > 12 && L[0] < 45) {
          const key = rgb.map((v) => v >> 2).join(",");
          const e = neutral.get(key) ?? { r: 0, g: 0, b: 0, n: 0 };
          e.r += rgb[0]; e.g += rgb[1]; e.b += rgb[2]; e.n += 1;
          neutral.set(key, e);
        }
        continue;
      }
      if (C < 20) continue;
      let best = -1, bestD = 15;
      for (let k = 0; k < EXPECTED.length; k += 1) {
        if (Math.abs(L[0] - EXPECTED[k].L) > 14) continue; // свечение окон — мимо
        const d = dE(L, labOf(EXPECTED[k].px));
        if (d < bestD) { bestD = d; best = k; }
      }
      if (best < 0) continue;
      const cell = acc[best];
      cell.n += 1; cell.r += rgb[0]; cell.g += rgb[1]; cell.b += rgb[2];
    }
    const total = acc.reduce((s, c) => s + c.n, 0);
    const tones = acc.map((c, k) => {
      const rgb = c.n ? [c.r / c.n, c.g / c.n, c.b / c.n] : null;
      const L = rgb ? labOf(rgb) : null;
      return {
        key: TONES[k].key,
        label: TONES[k].label,
        token: TONES[k].token,
        expectedPixel: hex(EXPECTED[k].px),
        px: c.n,
        pixel: rgb ? hex(rgb) : "—",
        L: L ? L[0] : null,
        C: L ? Math.hypot(L[1], L[2]) : null,
        share: total ? (c.n / total) * 100 : 0,
        contrastPaper: rgb ? contrast(rgb, PAPER_RGB) : null,
      };
    });
    const sorted = [...tones].filter((t) => t.share >= 1).sort((a, b) => b.L - a.L);
    const deltas = sorted.slice(1).map((t, i) => ({ from: sorted[i].key, to: t.key, dL: Math.abs(sorted[i].L - t.L), dE: dE(labOf(sorted[i].pixel), labOf(t.pixel)) }));
    const paperEntry = [...neutral.values()].sort((a, b) => b.n - a.n)[0];
    const paperPixel = paperEntry ? [paperEntry.r / paperEntry.n, paperEntry.g / paperEntry.n, paperEntry.b / paperEntry.n] : null;
    const result = {
      name: frame.name,
      file,
      tones,
      deltas,
      minDelta: deltas.length ? Math.min(...deltas.map((d) => d.dL)) : null,
      minContrastPaper: Math.min(...tones.filter((t) => t.share >= 1 && t.contrastPaper !== null).map((t) => t.contrastPaper)),
      paperPixel: paperPixel ? hex(paperPixel) : "—",
      paperL: paperPixel ? labOf(paperPixel)[0] : null,
    };
    report.frames.push(result);
    console.log(
      `${frame.name}: тонов ≥1 % ${sorted.length} · мин ΔL* ${result.minDelta?.toFixed(1)} · мин контраст к бумаге ${result.minContrastPaper.toFixed(2)}:1\n` +
        tones.map((t) => `   ${t.label.padEnd(12)} ${t.pixel} L* ${t.L?.toFixed(1)} C* ${t.C?.toFixed(1)} · ${t.share.toFixed(1)} % пикселей краски`).join("\n") +
        `\n   ночная бумага (нейтраль): ${result.paperPixel} L* ${result.paperL?.toFixed(1)}`,
    );
    if (deltas.length) console.log(`   ΔL* соседних: ${deltas.map((d) => `${d.from}→${d.to} ${d.dL.toFixed(1)}`).join(" · ")}`);
  }
} finally {
  await browser.close();
}
writeFileSync(join(SHOTS, "night.json"), JSON.stringify(report, null, 2), "utf8");
console.log(`\n${join(SHOTS, "night.json")}`);
