#!/usr/bin/env node
// fps / кадр / p95 продукта `?scene=3d` на 760 / 5 000 / 30 000 / 56 000 м:
// одна и та же страница и процедура для «базы» и для `?look=next` — сравнение
// apples-to-apples (замер 90 кадров пана, headed Chromium, 1280×720 DPR1).
//
//   node scripts/serve-test.mjs "<abs web>" 8819
//   LOOK_TAG=base node scripts/look-next-perf.mjs
//   LOOK_TAG=look LOOK_QUERY=look=next node scripts/look-next-perf.mjs
//
// Процедура — та же, что в contour-clip-shots.mjs: setView → ждём settled и
// догрузку тайлов → measure(90, { panX }). Headless выключен: в headless WebGL
// уходит в SwiftShader и fps врёт.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots", "look-next");
const BASE = process.env.LOOK_BASE ?? "http://127.0.0.1:8819";
const QUERY = process.env.LOOK_QUERY ?? "";
const TAG = process.env.LOOK_TAG ?? "default";
const PAGE = `${BASE}/puls-moskvy/v2/app/?scene=3d&t=13:00${QUERY ? `&${QUERY}` : ""}`;

/** Высоты из приёмки; pan — тот же шаг пана, что в contour-clip-shots.mjs. */
const VIEWS = [
  { id: "h760", height: 760, pan: 4 },
  { id: "h5000", height: 5000, pan: 20 },
  { id: "h30000", height: 30000, pan: 120 },
  { id: "h56000", height: 56000, pan: 240 },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: false,
  args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
});

const report = { tag: TAG, query: QUERY, page: PAGE, views: [], errors: [] };
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => report.errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") report.errors.push(message.text());
  });

  await page.goto(PAGE, { waitUntil: "load" });
  await page.waitForFunction(() => Boolean(window.__v2Scene3d?.ready), { timeout: 120_000 });
  await page.evaluate(() => window.__v2Scene3d.waitForStream?.(180_000));
  await page.waitForFunction(
    () => {
      const scene = window.__v2Scene3d;
      if (!scene) return false;
      const stats = scene.snapshot();
      return Number(stats.buildings) > 0 && Number(stats.tiles) > 0;
    },
    { timeout: 120_000 },
  );
  await page.waitForFunction(() => window.__v2Scene3d.currentView().settled === true, { timeout: 60_000 });
  await page.waitForTimeout(1200);

  report.gpu = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const gl = canvas?.getContext("webgl2");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "n/a";
  });

  for (const view of VIEWS) {
    await page.evaluate((h) => window.__v2Scene3d.setView(null, h), view.height);
    await page.waitForFunction(() => window.__v2Scene3d.currentView().settled === true, { timeout: 60_000 });
    await page.evaluate(() => window.__v2Scene3d.waitForStream?.(120_000));
    await page.waitForFunction(
      () => {
        const stats = window.__v2Scene3d.snapshot();
        return Number(stats.buildings) > 0 && Number(stats.tiles) > 0;
      },
      { timeout: 120_000 },
    );
    await page.waitForTimeout(700);
    const idle = await page.evaluate(() => {
      const stats = window.__v2Scene3d.snapshot();
      const current = window.__v2Scene3d.currentView();
      return {
        heightM: Math.round(current.height),
        buildings: stats.buildings,
        tiles: stats.tiles,
        triangles: stats.triangles,
        calls: stats.calls,
        windowsOn: stats.windowsOn,
      };
    });
    const measured = await page.evaluate(
      ({ n, px }) => window.__v2Scene3d.measure(n, { panX: px }),
      { n: 90, px: view.pan },
    );
    const entry = {
      id: view.id,
      height: view.height,
      idle,
      fps: measured.fps,
      frameMs: measured.frameMs,
      p95: measured.frameP95,
      renderMs: measured.renderMs,
      triangles: measured.triangles,
      calls: measured.calls,
    };
    report.views.push(entry);
    console.log(
      `[${TAG}] ${view.id}: H=${idle.heightM} м · fps ${measured.fps} · кадр ${measured.frameMs} мс · ` +
        `p95 ${measured.frameP95} мс · render ${measured.renderMs} мс · тр. ${measured.triangles} · calls ${measured.calls}`,
    );
  }
  await context.close();
} finally {
  await browser.close();
}

mkdirSync(SHOTS, { recursive: true });
const out = join(SHOTS, `perf-${TAG}.json`);
writeFileSync(out, JSON.stringify(report, null, 2), "utf8");
const worst = Math.max(...report.views.map((v) => v.p95));
console.log(`\n${TAG}: худший p95 ${worst} мс · ${out}`);
if (report.errors.length) console.log("ошибки консоли:", report.errors.slice(0, 3).join(" | "));
