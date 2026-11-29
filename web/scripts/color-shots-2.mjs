#!/usr/bin/env node
// Кадры второй итерации цвета: D/E/F — день и ночь, плюс дефолтный кадр для
// сверки «0 различающихся пикселей».
//
// Что делает: собирает Pages-раскладку из dist (подпапка /puls-moskvy), поднимает
// статик-сервер, снимает 390×844 DPR2 без HUD и без открытой карточки, затем
// пишет те же кадры в градациях серого.
//
// Один ракурс и место на всех кадрах: продуктовый вид `?scene=3d` и прибитый
// день `t=13:00` — иначе «сейчас» вечером дало бы ночной кадр. Ночь — `t=22:00`.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { readPng, writePng } from "./png-pixels.mjs";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, ".color-shots-2");
const SITE = join(ROOT, "puls-moskvy");
const PORT = Number(process.env.SHOT_PORT ?? 4198);
const BASE = `http://127.0.0.1:${PORT}/puls-moskvy/`;
const SHOTS = join(WEB_ROOT, "shots", process.env.SHOT_DIR ?? "color-system-2026-11-30");

const DAY = "13:00";
const NIGHT = "22:00";

const FRAMES = [
  { name: "default-day", query: `scene=3d&t=${DAY}`, note: "без ?color= · день 13:00" },
  { name: "D-day", query: `scene=3d&color=d&t=${DAY}`, note: "?color=d · балл, крыша · день" },
  { name: "E-day", query: `scene=3d&color=e&t=${DAY}`, note: "?color=e · этажность, крыша · день" },
  { name: "F-day", query: `scene=3d&color=f&t=${DAY}`, note: "?color=f · пятно, стена · день" },
  { name: "D-night", query: `scene=3d&color=d&t=${NIGHT}`, note: "?color=d · балл · ночь 22:00" },
  { name: "E-night", query: `scene=3d&color=e&t=${NIGHT}`, note: "?color=e · этажность · ночь 22:00" },
  { name: "F-night", query: `scene=3d&color=f&t=${NIGHT}`, note: "?color=f · пятно · ночь 22:00" },
];

if (!existsSync(DIST)) throw new Error("нет dist — сначала next build");

function prepare() {
  rmSync(SITE, { recursive: true, force: true });
  mkdirSync(SITE, { recursive: true });
  cpSync(DIST, SITE, { recursive: true });
}

async function waitForServer() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(BASE);
      if (response.ok) return;
    } catch {
      /* сервер ещё поднимается */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("статик-сервер не поднялся");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForFrame(page) {
  await page.waitForFunction(
    () => {
      const scene = window.__v2Scene3d;
      return Boolean(scene && (scene.ready || scene.error));
    },
    { timeout: 90_000 },
  );
  const error = await page.evaluate(() => window.__v2Scene3d?.error ?? null);
  if (error) throw new Error(`сцена не поднялась: ${error}`);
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
  await page.waitForFunction(
    () => window.__v2Scene3d?.currentView()?.settled === true,
    { timeout: 20_000 },
  );
  await sleep(400);
}

/** Серый кадр: линейная яркость Rec.709, обратно в sRGB (без сдвига тона). */
function toGray(image) {
  const { width, height, data } = image;
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const toLin = (v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const y = 0.2126 * toLin(data[i]) + 0.7152 * toLin(data[i + 1]) + 0.0722 * toLin(data[i + 2]);
    const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
    const g = Math.round(Math.min(1, Math.max(0, toSrgb(y))) * 255);
    out[i] = g;
    out[i + 1] = g;
    out[i + 2] = g;
    out[i + 3] = 255;
  }
  return { width, height, data: out };
}

prepare();
const server = spawn(process.execPath, [join(WEB_ROOT, "scripts", "serve-test.mjs"), ROOT, String(PORT)], {
  cwd: WEB_ROOT,
  stdio: "ignore",
});

let browser;
try {
  await waitForServer();
  mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();

  const rows = [];
  for (const frame of FRAMES) {
    await page.goto(`${BASE}v2/app/?${frame.query}`, { waitUntil: "load" });
    await waitForFrame(page);
    const file = `${frame.name}.png`;
    await page.screenshot({ path: join(SHOTS, file) });
    const grayFile = `${frame.name}-gray.png`;
    writePng(join(SHOTS, grayFile), toGray(readPng(join(SHOTS, file))));
    rows.push({ ...frame, file, grayFile });
    console.log(`снят ${file} (+ ${grayFile})`);
  }

  writeFileSync(
    join(SHOTS, "frames.json"),
    JSON.stringify({ frames: rows, base: BASE }, null, 2),
    "utf8",
  );
  console.log(`кадров: ${rows.length * 2} в ${SHOTS}`);
} finally {
  if (browser) await browser.close();
  server.kill();
  rmSync(ROOT, { recursive: true, force: true });
}
