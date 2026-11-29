#!/usr/bin/env node
// Один кадр сцены в файл — для пиксельной сверки «до/после» (дефолтный кадр).
// Использование: node scripts/color-verify.mjs <out.png> "<query>"
// Пример: node scripts/color-verify.mjs .color-verify/after.png "scene=3d&t=13:00"
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, ".color-verify-site");
const SITE = join(ROOT, "puls-moskvy");
const PORT = Number(process.env.SHOT_PORT ?? 4196);
const BASE = `http://127.0.0.1:${PORT}/puls-moskvy/`;

const [outArg, query] = process.argv.slice(2);
if (!outArg || !query) {
  console.error('usage: node scripts/color-verify.mjs <out.png> "<query>"');
  process.exit(1);
}
const out = resolve(WEB_ROOT, outArg);
if (!existsSync(DIST)) throw new Error("нет dist");

rmSync(SITE, { recursive: true, force: true });
mkdirSync(SITE, { recursive: true });
cpSync(DIST, SITE, { recursive: true });
const server = spawn(
  process.execPath,
  [join(WEB_ROOT, "scripts", "serve-test.mjs"), ROOT, String(PORT)],
  { cwd: WEB_ROOT, stdio: "ignore" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
try {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(BASE)).ok) break;
    } catch {
      /* поднимается */
    }
    if (Date.now() > deadline) throw new Error("сервер не поднялся");
    await sleep(250);
  }
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await page.goto(`${BASE}v2/app/?${query}`, { waitUntil: "load" });
  await page.waitForFunction(
    () => {
      const scene = window.__v2Scene3d;
      return Boolean(scene && (scene.ready || scene.error));
    },
    { timeout: 90_000 },
  );
  await page.evaluate(() => window.__v2Scene3d.waitForStream(120_000));
  await page.waitForFunction(
    () => {
      const scene = window.__v2Scene3d;
      if (!scene) return false;
      const stats = scene.snapshot();
      return Number(stats.buildings) > 0 && Number(stats.tiles) > 0;
    },
    { timeout: 60_000 },
  );
  await page.waitForFunction(() => window.__v2Scene3d?.currentView()?.settled === true, {
    timeout: 20_000,
  });
  await sleep(400);
  mkdirSync(dirname(out), { recursive: true });
  await page.screenshot({ path: out });
  console.log(`снят ${out}`);
} finally {
  if (browser) await browser.close();
  server.kill();
  rmSync(ROOT, { recursive: true, force: true });
}
