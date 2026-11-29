#!/usr/bin/env node
// Кадры и замеры пробы /v2/probe3d/ (Фаза 0, вид r01).
//
//   node scripts/probe3d-shot.mjs [--headless] [--keep]
//
// Готовит статик-сервер на СВОЁМ порту 4311 (scripts/serve-test.mjs),
// снимает кадры 1280×720 DPR1 и 390×844 DPR2, склейку «референс | наше»,
// печатает дома/деревья/вызовы/треугольники/мс кадра/текстуры и проверяет,
// что resize не ломает сцену.
//
// Данные (634 МБ) не копируются: .shot/puls-moskvy — junction на web/dist.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, ".shot");
const SITE = join(ROOT, "puls-moskvy");
const PORT = Number(process.env.PROBE3D_PORT ?? 4311);
const BASE_URL = `http://127.0.0.1:${PORT}/puls-moskvy/`;
const PAGE_URL = `${BASE_URL}v2/probe3d/`;
const SHOTS = join(WEB_ROOT, "shots", "poc3d");
const REFERENCE = join(REPO_ROOT, "design", "refs3d", "r01.jpg");

const flags = process.argv.slice(2);
const headless = flags.includes("--headless");

const VIEWS = [
  { file: "r01-like-1280.png", width: 1280, height: 720, dpr: 1 },
  { file: "r01-like-390.png", width: 390, height: 844, dpr: 2 },
];

async function waitForServer() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(PAGE_URL)).ok) return;
    } catch {
      // сервер ещё стартует
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("сервер не поднялся");
}

async function waitForScene(page) {
  await page.waitForFunction(
    () => Boolean(window.__probe3d && (window.__probe3d.ready === true || window.__probe3d.error)),
    undefined,
    { timeout: 120_000 },
  );
  const error = await page.evaluate(() => window.__probe3d?.error ?? null);
  if (error) throw new Error(`сцена упала: ${error}`);
}

/** Проверка resize: меняем размер, ждём кадр, проверяем canvas и треугольники. */
async function checkResize(page, width, height, dpr) {
  const target = {
    width: Math.max(240, Math.round(width * 0.7)),
    height: Math.max(240, Math.round(height * 0.7)),
  };
  const stats = await page.evaluate(async (size) => {
    const handle = window.__probe3d;
    if (!handle?.resize) throw new Error("нет resize в window.__probe3d");
    handle.resize(size.width, size.height);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const fresh = await handle.measure(10);
    const canvas = document.querySelector("canvas.probe3d__canvas");
    return {
      ...fresh,
      canvasWidth: canvas?.width ?? 0,
      canvasHeight: canvas?.height ?? 0,
    };
  }, target);

  const errors = [];
  if (Math.abs(stats.canvasWidth - Math.round(target.width * dpr)) > 1) {
    errors.push(`canvas.width=${stats.canvasWidth}, ожидали ${Math.round(target.width * dpr)}`);
  }
  if (Math.abs(stats.canvasHeight - Math.round(target.height * dpr)) > 1) {
    errors.push(`canvas.height=${stats.canvasHeight}, ожидали ${Math.round(target.height * dpr)}`);
  }
  if (stats.triangles < 1000) errors.push(`треугольников после resize: ${stats.triangles}`);

  // Возвращаем прежний размер и пересобираем кадр.
  await page.evaluate(async (size) => {
    const handle = window.__probe3d;
    handle?.resize(size.width, size.height);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, { width, height });

  return { target, stats, errors };
}

function formatStats(label, stats) {
  const textures = (stats.textures ?? [])
    .map((t) => `${t.name} ${t.width}×${t.height} (${(t.bytes / 1024 / 1024).toFixed(2)} МБ)`)
    .join(", ");
  return (
    `${label}: дома=${stats.buildings} деревья=${stats.trees} z${stats.zoom} тайлов=${stats.tiles} ` +
    `плита=${stats.spanM}м calls=${stats.calls} triangles=${stats.triangles} ` +
    `кадр=${stats.frameMs}мс render=${stats.renderMs}мс кадр(css)=${stats.width}×${stats.height}\n` +
    `  текстуры: ${textures}`
  );
}

/**
 * Склейка «референс | наше»: одинаковые панели 1280 px по ширине,
 * подписи сверху, поля бумаги — как лист.
 */
async function shootCompare(browser, stats) {
  const caption =
    `проба · матросская тишина · ${stats.buildings} домов · ${stats.spanM} м · орто 35.264°/45°`;
  const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><style>
  html, body { margin: 0; background: #f5f2ed; }
  .wrap { display: flex; gap: 24px; padding: 24px; width: max-content; }
  figure { margin: 0; width: 1280px; }
  figcaption { font: 500 15px/1.3 ui-monospace, Menlo, Consolas, monospace;
    letter-spacing: .08em; text-transform: uppercase; color: #8a877e; padding: 0 0 10px; }
  img { display: block; width: 1280px; height: 720px; object-fit: contain;
    background: #f5f2ed; border: 1px solid #ddd9cf; }
</style></head><body>
  <div class="wrap">
    <figure><figcaption>референс r01</figcaption>
      <img src="${pathToFileURL(REFERENCE).toString()}"></figure>
    <figure><figcaption>${caption}</figcaption>
      <img src="${pathToFileURL(join(SHOTS, "r01-like-1280.png")).toString()}"></figure>
  </div>
</body></html>`;
  const file = join(ROOT, "compare.html");
  writeFileSync(file, html, "utf8");
  const page = await browser.newPage({ viewport: { width: 1280 * 2 + 24 * 3, height: 810 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(file).toString(), { waitUntil: "load" });
  await page.waitForFunction(
    () => Array.from(document.images).every((img) => img.complete && img.naturalWidth > 0),
    undefined,
    { timeout: 30_000 },
  );
  const out = join(SHOTS, "compare-r01.png");
  await page.locator(".wrap").screenshot({ path: out });
  await page.close();
  console.log(`compare-r01.png: ${out}`);
}

async function main() {
  if (!existsSync(join(DIST, "v2", "probe3d", "index.html"))) {
    console.error("Нет dist/v2/probe3d/ — сначала npm run build.");
    process.exit(1);
  }
  if (!existsSync(REFERENCE)) {
    console.error(`Нет референса ${REFERENCE}`);
    process.exit(1);
  }
  mkdirSync(SHOTS, { recursive: true });
  mkdirSync(ROOT, { recursive: true });
  if (!existsSync(SITE)) symlinkSync(DIST, SITE, "junction");

  const server = spawn(
    process.execPath,
    [join(WEB_ROOT, "scripts", "serve-test.mjs"), ROOT, String(PORT)],
    { cwd: WEB_ROOT, stdio: ["ignore", "inherit", "inherit"] },
  );

  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch({
      headless,
      args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
    });

    let mainStats = null;
    for (const view of VIEWS) {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        deviceScaleFactor: view.dpr,
      });
      const page = await context.newPage();
      const consoleErrors = [];
      page.on("pageerror", (error) => consoleErrors.push(String(error)));
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text());
      });

      await page.goto(PAGE_URL, { waitUntil: "load" });
      await waitForScene(page);
      const stats = await page.evaluate(() => window.__probe3d.measure(60));
      if (view.width >= 1280) mainStats = stats;

      await page.screenshot({ path: join(SHOTS, view.file) });

      const resize = await checkResize(page, view.width, view.height, view.dpr);

      console.log(formatStats(view.file, stats));
      if (resize.errors.length > 0) {
        console.log(`  resize ${resize.target.width}×${resize.target.height}: ПЛОХО — ${resize.errors.join("; ")}`);
        process.exitCode = 1;
      } else {
        console.log(
          `  resize ${resize.target.width}×${resize.target.height}: ок, canvas=${resize.stats.canvasWidth}×${resize.stats.canvasHeight}, triangles=${resize.stats.triangles}`,
        );
      }
      if (consoleErrors.length > 0) {
        console.log(`  ошибки консоли: ${consoleErrors.slice(0, 5).join(" | ")}`);
      }
      await context.close();
    }

    await shootCompare(browser, mainStats);
  } finally {
    await browser?.close();
    server.kill();
  }
}

await main();
