#!/usr/bin/env node
// Замер паузы главного потока при загрузке слоя работ: `/v2/app/?worksperf=1`.
//
// Только инструмент: ничего не оптимизирует. Берёт записи `window.__worksPerf`
// (см. app/layers/works-perf.ts) по 3 повтора на режим, каждый повтор — в новом
// контексте браузера (холодный кэш).
//
//   node scripts/serve-test.mjs "<abs .pages-root>" 8831
//   WORKS_PERF_BASE=http://127.0.0.1:8831/puls-moskvy node scripts/works-load-perf.mjs
//
// Headed Chromium: в headless WebGL уходит в SwiftShader, тайминги врут.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const BASE = process.env.WORKS_PERF_BASE ?? "http://127.0.0.1:8831/puls-moskvy";
const REPEATS = Number(process.env.WORKS_PERF_REPEATS ?? 3);
const OUT_DIR = join(WEB_ROOT, "shots", "works-perf");

const browser = await chromium.launch({
  headless: false,
  args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization", "--disable-http-cache"],
});

const errors = [];

async function newPage() {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return { context, page };
}

async function measure2d() {
  const { context, page } = await newPage();
  try {
    await page.goto(`${BASE}/v2/app/?worksperf=1&theme=dark`, { waitUntil: "load" });
    await page.waitForFunction(() => Boolean(window.__map?.isStyleLoaded?.()), {
      timeout: 120_000,
    });
    await page.waitForFunction(
      () => {
        const button = document.querySelector('button[data-v2-chip="works"]');
        return Boolean(button) && !button.disabled;
      },
      { timeout: 60_000 },
    );
    // Дать карте устояться, чтобы load работ не соревновался с первичным стримом.
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      document.querySelector('button[data-v2-chip="works"]').click();
    });
    await page.waitForFunction(() => (window.__worksPerf?.length ?? 0) >= 1, {
      timeout: 180_000,
    });
    const record = await page.evaluate(() => window.__worksPerf?.[0] ?? null);
    const sourceLoaded = await page.evaluate(() =>
      Boolean(window.__map?.isSourceLoaded?.("works")),
    );
    return { ...record, sourceLoaded };
  } finally {
    await context.close();
  }
}

async function measure3d() {
  const { context, page } = await newPage();
  try {
    await page.goto(`${BASE}/v2/app/?scene=3d&worksperf=1`, { waitUntil: "load" });
    await page.waitForFunction(() => Boolean(window.__v2Scene3d?.ready), {
      timeout: 180_000,
    });
    await page.evaluate(() => void window.__v2Scene3d?.waitForStream?.(180_000));
    await page.waitForFunction(
      () => window.__v2Scene3d?.currentView?.().settled === true,
      { timeout: 90_000 },
    );
    // Сцена в покое: замеряем именно загрузку работ, а не фоновый стрим тайлов.
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      void window.__v2Scene3d?.debug?.works?.load?.();
    });
    await page.waitForFunction(() => (window.__worksPerf?.length ?? 0) >= 1, {
      timeout: 180_000,
    });
    const record = await page.evaluate(() => window.__worksPerf?.[0] ?? null);
    const counts = await page.evaluate(() => window.__v2Scene3d?.debug?.works?.counts ?? null);
    return { ...record, counts };
  } finally {
    await context.close();
  }
}

const STAGES = ["fetchMs", "jsonParseMs", "parseMs", "buildMs", "maxLongTaskMs", "totalMs"];

function median(values) {
  const sorted = values.filter((v) => typeof v === "number").sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10;
}

function summarize(records) {
  const medianRecord = {};
  for (const stage of STAGES) medianRecord[stage] = median(records.map((r) => r[stage]));
  medianRecord.longTasksOver50 = median(records.map((r) => r.longTasksOver50));
  return medianRecord;
}

function printTable(mode, records, med) {
  const head = ["run", "fetch", "json", "parse", "build", "maxLT", ">50ms", "total"];
  console.log(`\n${mode}: ${"| " + head.join(" | ")} |`);
  records.forEach((r, index) => {
    console.log(
      `${mode} #${index + 1}: ${[
        r.fetchMs,
        r.jsonParseMs,
        r.parseMs,
        r.buildMs,
        r.maxLongTaskMs,
        r.longTasksOver50,
        r.totalMs,
      ].join(" | ")}`,
    );
  });
  console.log(
    `${mode} med: ${[
      med.fetchMs,
      med.jsonParseMs,
      med.parseMs,
      med.buildMs,
      med.maxLongTaskMs,
      med.longTasksOver50,
      med.totalMs,
    ].join(" | ")}`,
  );
}

const result = { base: BASE, repeats: REPEATS, page2d: [], page3d: [], errors };
try {
  result.gpu = await (async () => {
    const { context, page } = await newPage();
    try {
      await page.goto(`${BASE}/v2/app/`, { waitUntil: "load" });
      await page
        .waitForFunction(() => Boolean(window.__map?.isStyleLoaded?.()), { timeout: 60_000 })
        .catch(() => undefined);
      return await page.evaluate(() => {
        const canvas = document.querySelector("canvas");
        const gl = canvas?.getContext("webgl2");
        const ext = gl?.getExtension("WEBGL_debug_renderer_info");
        return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "n/a";
      });
    } finally {
      await context.close();
    }
  })();

  for (let i = 0; i < REPEATS; i++) {
    result.page2d.push(await measure2d());
    result.page3d.push(await measure3d());
  }
} finally {
  await browser.close();
}

result.median2d = summarize(result.page2d);
result.median3d = summarize(result.page3d);
result.errors = errors.slice(0, 20);

mkdirSync(OUT_DIR, { recursive: true });
const out = join(OUT_DIR, "works-perf.json");
writeFileSync(out, JSON.stringify(result, null, 2), "utf8");

console.log(`\nGPU: ${result.gpu}`);
printTable("2D", result.page2d, result.median2d);
printTable("3D", result.page3d, result.median3d);
console.log(`\nмедианы и повторы: ${out}`);
if (result.errors.length) console.log("ошибки консоли:", result.errors.slice(0, 3).join(" | "));
