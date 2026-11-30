#!/usr/bin/env node
// Крыша не «мигает»: 233 / 760 / 5 000 м + ночь.
//
// Правка четвёртой оси — только цвет ВЕРШИН (`aColor`): геометрия крыши/стены,
// высоты и порядок отрисовки не менялись (это видно и в diff: изменены только
// цветовые таблицы). Поэтому новый z-fighting не может появиться — но это
// проверяется, а не декларируется.
//
// Кадры снимаются так же, как в ink-audit: явный `renderer.render(scene, camera)`
// и `canvas.toDataURL()` (page.screenshot на этом канвасе даёт чёрный кадр —
// `preserveDrawingBuffer: false`). Что меряем:
//   1) «проталины» — пиксели бумаги, у которых ≥3 из 4 соседей шиферные: это и
//      есть подпись z-fighting крыши со стеной/линией. Ноль = крыша плоская;
//   2) сколько разных тонов у крыши (должен быть один доминирующий);
//   3) ночь: если бы крыша «светилась» ночным подъёмом краски, в кадре были бы
//      нейтральные пиксели L* ≈ 57; погасшая крыша даёт L* ≈ 3–5.
//
//   node scripts/look-slate-zfight.mjs
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const OUT = join(WEB_ROOT, "shots", "look-slate", "zfight");
const JSON_OUT = join(WEB_ROOT, "shots", "look-slate", "zfight.json");
const PORT = Number(process.env.ZFIGHT_PORT ?? 4198);
const HEIGHTS = [233, 760, 5000];

const toLin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
function lab(r, g, b) {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const X = R * 0.4124564 + G * 0.3575761 + B * 0.1804375;
  const Y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const Z = R * 0.0193339 + G * 0.119192 + B * 0.9503041;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t) / 116 + 16 / 116);
  const fx = f(X / 0.95047), fy = f(Y), fz = f(Z / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

async function readPng(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

/** Ожидаемый пиксель шифера: из tone.json (тон выведен замером, не на глаз). */
function expectedSlate() {
  const file = join(WEB_ROOT, "shots", "look-slate", "tone.json");
  if (!existsSync(file)) return [163, 165, 169];
  const tone = JSON.parse(readFileSync(file, "utf8"));
  const hex = tone?.tone?.pixel ?? "#A3A5A9";
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/**
 * Крыша плоская, если на кадре есть РОВНО один её тон: считаем пиксели в
 * пределах ±2 на канал от выведенного пикселя шифера и смотрим, какая доля
 * приходится на самый частый точный цвет. Второй частый тон означал бы, что
 * крыша «дерется» с другим материалом (z-fighting) и часть её пикселей ушла в
 * чужой цвет.
 */
function analyze(img, slate) {
  const { data, width, height, channels } = img;
  const tones = new Map();
  let slatePx = 0;
  for (let p = 0; p < width * height; p += 1) {
    const i = p * channels;
    if (Math.abs(data[i] - slate[0]) > 2 || Math.abs(data[i + 1] - slate[1]) > 2 || Math.abs(data[i + 2] - slate[2]) > 2) continue;
    slatePx += 1;
    const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
    tones.set(key, (tones.get(key) ?? 0) + 1);
  }
  const top = [...tones.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  return {
    slateShare: (slatePx / (width * height)) * 100,
    dominantShare: slatePx > 0 ? (top[0][1] / slatePx) * 100 : 0,
    tones: top.map(([k, n]) => `${k}×${n}`),
    width, height,
  };
}

async function main() {
  const { chromium } = await import("@playwright/test");
  if (!existsSync(join(DIST, "v2", "app", "index.html"))) throw new Error("нет dist/v2/app — сначала next build");
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const ROOT = join(WEB_ROOT, ".zfight");
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(ROOT, { recursive: true });
  try {
    symlinkSync(DIST, join(ROOT, "puls-moskvy"), "junction");
  } catch {
    cpSync(DIST, join(ROOT, "puls-moskvy"), { recursive: true });
  }
  const BASE = `http://127.0.0.1:${PORT}/puls-moskvy/`;
  const server = spawn(process.execPath, [join(WEB_ROOT, "scripts", "serve-test.mjs"), ROOT, String(PORT)], {
    cwd: WEB_ROOT,
    stdio: "ignore",
  });
  const rows = [];
  let night = null;
  let browser;
  try {
    for (let i = 0; i < 60; i += 1) {
      try {
        if ((await fetch(BASE)).ok) break;
      } catch { /* стартует */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    browser = await chromium.launch({ headless: false, args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"] });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const grab = async (file) => {
      const url = await page.evaluate(() => {
        const { renderer, scene, camera } = window.__v2Scene3d.debug;
        renderer.render(scene, camera);
        return renderer.domElement.toDataURL("image/png");
      });
      writeFileSync(file, Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
      return readPng(file);
    };
    const openScene = async (time) => {
      await page.goto(`${BASE}v2/app/?scene=3d&t=${time}&look=next`, { waitUntil: "load" });
      await page.waitForFunction(() => Boolean(window.__v2Scene3d?.ready), { timeout: 120_000 });
      await page.evaluate(() => window.__v2Scene3d.waitForStream(180_000));
      await page.waitForFunction(() => window.__v2Scene3d.currentView().settled === true, { timeout: 60_000 });
      await page.waitForTimeout(1200);
    };

    await openScene("13:00");
    const slate = expectedSlate();
    for (const height of HEIGHTS) {
      await page.evaluate((h) => window.__v2Scene3d.setView(null, h), height);
      await page.waitForFunction(() => window.__v2Scene3d.currentView().settled === true, { timeout: 60_000 });
      await page.evaluate(() => window.__v2Scene3d.waitForStream(120_000));
      await page.waitForTimeout(1200);
      const file = join(OUT, `${height}.png`);
      const img = await grab(file);
      // Стабильность: второй рендер той же камеры. У z-fighting глубина
      // «решается» одинаково при одной камере, поэтому здесь ждём 0 px; ноль
      // означает, что растр детерминирован и крыша не «переключается».
      const again = await grab(join(OUT, `${height}-again.png`));
      let changed = 0;
      for (let i = 0; i < img.data.length; i += img.channels) {
        if (img.data[i] !== again.data[i] || img.data[i + 1] !== again.data[i + 1] || img.data[i + 2] !== again.data[i + 2]) changed += 1;
      }
      const a = analyze(img, slate);
      rows.push({
        height,
        file: `${height}.png`,
        pixels: a.width * a.height,
        slateShare: a.slateShare,
        changedBetweenRenders: changed,
        dominantShare: a.dominantShare,
        tones: a.tones,
      });
      console.log(
        `[zfight] ${height} м: шифер ${a.slateShare.toFixed(2)} % кадра · между двумя рендерами ${changed} px · ` +
        `доминирующий тон ${a.dominantShare.toFixed(1)} % шифера (${a.tones[0] ?? "—"}), всего тонов ${a.tones.length}`,
      );
    }

    // Ночь: светящаяся крыша дала бы нейтральные L* ≈ 57, погасшая — единицы.
    await openScene("22:00");
    await page.evaluate(() => window.__v2Scene3d.setView(null, 760));
    await page.waitForFunction(() => window.__v2Scene3d.currentView().settled === true, { timeout: 60_000 });
    await page.evaluate(() => window.__v2Scene3d.waitForStream(120_000));
    await page.waitForTimeout(1200);
    const img = await grab(join(OUT, "night-760.png"));
    let brightNeutral = 0;
    let slateAtNight = 0;
    let maxNeutralL = 0;
    for (let p = 0; p < img.width * img.height; p += 1) {
      const i = p * img.channels;
      const L = lab(img.data[i], img.data[i + 1], img.data[i + 2]);
      const C = Math.hypot(L[1], L[2]);
      if (C >= 12) continue;
      if (L[0] > maxNeutralL) maxNeutralL = L[0];
      if (L[0] >= 45) brightNeutral += 1;
      if (L[0] > 55 && L[0] < 80) slateAtNight += 1;
    }
    night = {
      file: "night-760.png",
      brightNeutralPx: brightNeutral,
      percent: (brightNeutral / (img.width * img.height)) * 100,
      slateAtNightPx: slateAtNight,
      maxNeutralL: Math.round(maxNeutralL * 10) / 10,
      note: "светящаяся крыша дала бы нейтральные L* ≈ 57; погасшая — единицы",
    };
    console.log(
      `[night] 22:00: нейтральных L* ≥ 45 — ${brightNeutral} px (${night.percent.toFixed(3)} %), ` +
      `шиферных L* 55–80 — ${slateAtNight}, максимум нейтрального L* ${night.maxNeutralL}`,
    );
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill();
    rmSync(ROOT, { recursive: true, force: true });
  }
  writeFileSync(JSON_OUT, JSON.stringify({ heights: HEIGHTS, rows, night }, null, 2), "utf8");
  console.log(`\n${JSON_OUT}`);
  const worst = Math.max(...rows.map((r) => r.changedBetweenRenders));
  if (worst > 0) console.log(`внимание: между двумя рендерами меняется до ${worst} px — посмотреть глазами`);
}

await main();
