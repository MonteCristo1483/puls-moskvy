#!/usr/bin/env node
// Кадры канона 390×844 DPR2 для владельца (смотрит с телефона).
// Раскладка как на Pages: dist лежит в подпапке /puls-moskvy (basePath next.config).
// Копировать 649 МБ dist на OneDrive — минуты, поэтому подпапка — junction на dist.
// Сервер — тот же serve-test.mjs, что у run-e2e.mjs; порт свой, чтобы не трогать
// чужой прогон (4173) и чужой статик (8809).
// Использование: node scripts/canon-shots.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, `.canon-test-${process.pid}`);
const SITE = join(ROOT, "puls-moskvy");
const PORT = Number(process.env.CANON_PORT ?? 8821);
const BASE = `http://127.0.0.1:${PORT}/puls-moskvy/`;
const SHOTS = join(WEB_ROOT, "shots");

if (!existsSync(join(DIST, "index.html"))) {
  console.error("Нет web/dist — сначала `npm run build`.");
  process.exit(1);
}

mkdirSync(SHOTS, { recursive: true });
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
symlinkSync(DIST, SITE, "junction");

const server = spawn(
  process.execPath,
  [join(WEB_ROOT, "scripts", "serve-test.mjs"), ROOT, String(PORT)],
  { cwd: WEB_ROOT, stdio: ["ignore", "inherit", "inherit"] },
);

async function waitForServer() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(BASE);
      if (response.ok) return;
    } catch {
      // ещё не слушает
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`сервер не поднялся: ${BASE}`);
}

const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");

const FILES = [
  "canon-1-first-screen.png",
  "canon-2-layers.png",
  "canon-3-legend.png",
];

async function main() {
  await waitForServer();
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));

    // 1. Первый экран: карта во весь экран, острова по краям.
    await page.goto(`${BASE}v2/app/`, { waitUntil: "load" });
    await page.waitForSelector(".v2app-canvas canvas", { timeout: 60_000 });
    await page.waitForFunction(
      () => {
        const canvas = document.querySelector(".v2app-canvas canvas");
        return Boolean(canvas && canvas.width > 0 && canvas.height > 0);
      },
      { timeout: 60_000 },
    );
    // Тайлы и шрифты: без паузы первый кадр пустой/полупустой.
    await page.waitForTimeout(3500);
    await page.screenshot({ path: join(SHOTS, FILES[0]) });

    // 2. Тот же экран с раскрытой панелью слоёв (пилюля «Слои · 5»).
    await page.locator("[data-v2-layers-pill]").click();
    await page.waitForSelector("[data-v2-chip]", { timeout: 10_000 });
    const rows = await page.locator("[data-v2-chip]").count();
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(SHOTS, FILES[1]) });

    // 3. Прототип карты: легенда с «СТРОЙКИ» под кадром.
    await page.goto(`${BASE}v2/map/`, { waitUntil: "load" });
    await page.waitForSelector(".v2map__keys", { timeout: 30_000 });
    await page.waitForFunction(
      () => {
        const map = window.__v2map;
        return Boolean(map && map.loaded() && map.areTilesLoaded());
      },
      { timeout: 60_000 },
    );
    await page.waitForTimeout(800);
    const worksKey = await page
      .locator(".v2map__key-name", { hasText: "СТРОЙКИ" })
      .count();
    await page.screenshot({ path: join(SHOTS, FILES[2]) });

    for (const file of FILES) {
      const kb = statSync(join(SHOTS, file)).size / 1024;
      console.log(`${file}: ${kb.toFixed(0)} КБ`);
    }
    console.log(`кадр 2: строк слоёв = ${rows}`);
    console.log(`кадр 3: «СТРОЙКИ» в легенде = ${worksKey ? "есть" : "нет"}`);
    if (errors.length) console.log(`ошибки страницы: ${errors.join(" | ")}`);
  } finally {
    await browser.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
} finally {
  server.kill();
  rmSync(ROOT, { recursive: true, force: true });
}
