#!/usr/bin/env node
// Временный скрипт: 4 кадра палитры clair/clair2 + выбранный дом с уже
// поднятого статика (по умолчанию 4181), чтобы не трогать чужой e2e на 4173.
// Раскладка Pages: BASE уже включает /puls-moskvy/.
// Использование: node scripts/shoot-clair.mjs
//                SHOTS_BASE=http://127.0.0.1:4182/puls-moskvy/ node scripts/shoot-clair.mjs
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots");
const BASE = process.env.SHOTS_BASE ?? "http://127.0.0.1:4181/puls-moskvy/";

const BUILDING_ID = 84742766; // тот же дом, что в e2e/v2-palette.spec.ts
const FRAMES = [
  ["palette-3-clair.png", "?palette=clair", false],
  ["palette-5-clair2.png", "?palette=clair2", false],
  ["palette-4-clair-selected.png", `?palette=clair&building=${BUILDING_ID}`, true],
  ["palette-4-mono-selected.png", `?palette=mono&building=${BUILDING_ID}`, true],
];

/** То же ожидание карты, что в canon-shots.mjs. */
async function waitForAppMap(page, url) {
  await page.goto(url, { waitUntil: "load" });
  await page.waitForSelector(".v2app-canvas canvas", { timeout: 60_000 });
  await page.waitForFunction(
    () => {
      const canvas = document.querySelector(".v2app-canvas canvas");
      return Boolean(canvas && canvas.width > 0 && canvas.height > 0);
    },
    { timeout: 60_000 },
  );
  let mode = "tiles";
  try {
    await page.waitForFunction(
      () => {
        const map = window.__map;
        return Boolean(map && map.loaded() && map.areTilesLoaded());
      },
      { timeout: 45_000 },
    );
  } catch {
    mode = "timeout";
  }
  await page.waitForTimeout(1500);
  return mode;
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(BASE)).ok) break;
    } catch {
      // сервер ещё не слушает
    }
    if (Date.now() > deadline) throw new Error(`сервер не отвечает: ${BASE}`);
    await new Promise((r) => setTimeout(r, 250));
  }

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

    for (const [file, query, selected] of FRAMES) {
      const mode = await waitForAppMap(page, `${BASE}v2/app/${query}`);
      if (selected) {
        await page.waitForSelector('#building-sheet[data-sheet="open"]', {
          timeout: 90_000,
        });
        await page.waitForTimeout(1000);
      }
      await page.screenshot({ path: join(SHOTS, file) });
      const kb = statSync(join(SHOTS, file)).size / 1024;
      console.log(`${file}: ${kb.toFixed(0)} КБ, карта ${mode}, карточка ${selected ? "открыта" : "—"}`);
    }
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
}
