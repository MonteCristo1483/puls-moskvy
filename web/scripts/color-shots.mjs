#!/usr/bin/env node
// Кадры владельцу: цвет домов (A/B/C) и подсветка выбора (S1/S2/S3) + ночь.
//
// Что делает: собирает Pages-раскладку из dist (подпапка /puls-moskvy, как на
// проде), поднимает статик-сервер, снимает 7 кадров 390×844 DPR2 без HUD и без
// открытой карточки, затем пишет те же 7 кадров в градациях серого.
//
// Один ракурс и место на всех кадрах: продуктовый вид `?scene=3d` (тот же, что
// в проде) и прибитый день `t=13:00` — иначе «сейчас» вечером дало бы ночной
// кадр. Ночь — отдельный кадр `t=22:00`.
//
// Дом для подсветки берём программной ручкой `pick(x, y)` (без тапа, поэтому
// карточка не открывается) и дальше только `selectBuilding(id)`.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { readPng, writePng } from "./png-pixels.mjs";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, ".color-shots");
const SITE = join(ROOT, "puls-moskvy");
const PORT = Number(process.env.SHOT_PORT ?? 4197);
const BASE = `http://127.0.0.1:${PORT}/puls-moskvy/`;
const SHOTS = join(WEB_ROOT, "shots", "color-2026-11-30");

const DAY = "13:00";
const NIGHT = "22:00";

/** Кадры. `select` — поставить подсветку выбранного дома. */
const FRAMES = [
  { name: "A", query: `scene=3d&color=a&t=${DAY}`, note: "?color=a · день 13:00" },
  { name: "B", query: `scene=3d&color=b&t=${DAY}`, note: "?color=b · день 13:00" },
  { name: "C", query: `scene=3d&color=c&t=${DAY}`, note: "?color=c · день 13:00" },
  { name: "S1", query: `scene=3d&color=b&sel=outline&t=${DAY}`, select: true, note: "?color=b&sel=outline · день" },
  { name: "S2", query: `scene=3d&color=b&sel=fill&t=${DAY}`, select: true, note: "?color=b&sel=fill · день" },
  { name: "S3", query: `scene=3d&color=b&sel=marker&t=${DAY}`, select: true, note: "?color=b&sel=marker · день" },
  { name: "N22", query: `scene=3d&color=a&sel=outline&t=${NIGHT}`, select: true, note: "?color=a&sel=outline · ночь 22:00" },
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

/** id дома под центром кадра: программный pick, карточка не открывается. */
async function findBuildingId(page) {
  const box = await page.locator("[data-v3d-canvas]").boundingBox();
  if (!box) throw new Error("канвас не найден");
  const points = [];
  for (let dy = -0.18; dy <= 0.19; dy += 0.06) {
    for (let dx = -0.22; dx <= 0.23; dx += 0.055) {
      points.push([
        Math.round(box.width * (0.5 + dx)),
        Math.round(box.height * (0.5 + dy)),
      ]);
    }
  }
  points.push([Math.round(box.width / 2), Math.round(box.height / 2)]);
  return page.evaluate((pts) => {
    const scene = window.__v2Scene3d;
    for (const [x, y] of pts) {
      const hit = scene.pick(x, y);
      if (hit && hit.id) return { id: hit.id, x, y, address: hit.address };
    }
    return null;
  }, points);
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

  // 1. Дом для подсветки: тот же ракурс, что у всех кадров.
  await page.goto(`${BASE}v2/app/?${FRAMES[1].query}`, { waitUntil: "load" });
  await waitForFrame(page);
  const target = await findBuildingId(page);
  if (!target) throw new Error("pick не нашёл дом в центре кадра");
  console.log(`дом для подсветки: id=${target.id} (${target.address ?? "без адреса"}) в CSS ${target.x},${target.y}`);

  // 2. Кадры.
  const rows = [];
  for (const frame of FRAMES) {
    await page.goto(`${BASE}v2/app/?${frame.query}`, { waitUntil: "load" });
    await waitForFrame(page);
    if (frame.select) {
      await page.evaluate((id) => window.__v2Scene3d.selectBuilding(id), target.id);
      await sleep(500);
    }
    const file = `${frame.name}.png`;
    await page.screenshot({ path: join(SHOTS, file) });
    const grayFile = `${frame.name}-gray.png`;
    writePng(join(SHOTS, grayFile), toGray(readPng(join(SHOTS, file))));
    const selection = await page.evaluate(() => window.__v2Scene3d.selection());
    rows.push({ ...frame, file, grayFile, selection });
    console.log(`снят ${file} (+ ${grayFile}) sel=${selection.mode}:${selection.id}`);
  }

  writeFileSync(
    join(SHOTS, "frames.json"),
    JSON.stringify({ target, frames: rows, base: BASE }, null, 2),
    "utf8",
  );
  console.log(`кадров: ${rows.length * 2} в ${SHOTS}`);
} finally {
  if (browser) await browser.close();
  server.kill();
  rmSync(ROOT, { recursive: true, force: true });
}
