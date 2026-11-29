#!/usr/bin/env node
// Кадры и замеры пробы /v2/probe3d/.
//
//   node scripts/probe3d-shot.mjs [--headless] [--keep]
//
// Готовит статик-сервер на СВОЁМ порту 4300 (scripts/serve-test.mjs, как shot.mjs),
// снимает два кадра: 1280×720 DPR1 и 390×844 DPR2, печатает дома/вызовы/треугольники/
// мс кадра и проверяет, что resize не ломает сцену.
//
// Данные (634 МБ) не копируются: .shot/puls-moskvy — junction на web/dist.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, ".shot");
const SITE = join(ROOT, "puls-moskvy");
const PORT = Number(process.env.PROBE3D_PORT ?? 4300);
const BASE_URL = `http://127.0.0.1:${PORT}/puls-moskvy/`;
const PAGE_URL = `${BASE_URL}v2/probe3d/`;
const SHOTS = join(WEB_ROOT, "shots", "poc3d");

const flags = process.argv.slice(2);
const headless = flags.includes("--headless");

const VIEWS = [
  { file: "ortho-1280.png", width: 1280, height: 720, dpr: 1 },
  { file: "ortho-390.png", width: 390, height: 844, dpr: 2 },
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
      cssWidth: canvas?.getBoundingClientRect().width ?? 0,
      cssHeight: canvas?.getBoundingClientRect().height ?? 0,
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

async function main() {
  if (!existsSync(join(DIST, "v2", "probe3d", "index.html"))) {
    console.error("Нет dist/v2/probe3d/ — сначала npm run build.");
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

      await page.screenshot({ path: join(SHOTS, view.file) });

      const dpr = view.dpr;
      const resize = await checkResize(page, view.width, view.height, dpr);

      console.log(
        `${view.file}: дома=${stats.buildings} z${stats.zoom} тайлов=${stats.tiles} ` +
          `плита=${stats.spanM}м calls=${stats.calls} triangles=${stats.triangles} ` +
          `кадр=${stats.frameMs}мс render=${stats.renderMs}мс ` +
          `кадр(css)=${stats.width}×${stats.height}`,
      );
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
  } finally {
    await browser?.close();
    server.kill();
  }
}

await main();
