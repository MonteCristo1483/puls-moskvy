#!/usr/bin/env node
// D5: кадр заставки 390×844. Заставка живёт до `idle` карты или 2 с, поэтому
// снимаем не «через N секунд», а сразу как элемент `.bg-splash` смонтирован
// и ещё непрозрачен — иначе кадр ловит уже fade.
//
//   npm run build && node scripts/d5-splash-shot.mjs
//
// Раскладка как на GitHub Pages: dist → .shot-d5/puls-moskvy.
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, ".shot-d5");
const SITE = join(ROOT, "puls-moskvy");
const PORT = Number(process.env.D5_PORT ?? 4198);
// Тема зависит от времени суток (D3). Для кадра в отчёте фиксируем дневную
// через `?theme=light` — тот же детерминированный оверрайд, что в shot.mjs.
const QUERY = process.env.D5_QUERY ?? "?theme=light";
const BASE_URL = `http://127.0.0.1:${PORT}/puls-moskvy/`;
const OUT = join(WEB_ROOT, "shots", "d5-splash.png");

async function waitForServer() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(BASE_URL)).ok) return;
    } catch {
      // сервер ещё стартует
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("сервер не поднялся");
}

if (!existsSync(join(DIST, "index.html"))) {
  console.error("Нет web/dist — сначала `npm run build`.");
  process.exit(1);
}

rmSync(SITE, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
cpSync(DIST, SITE, { recursive: true });
mkdirSync(join(WEB_ROOT, "shots"), { recursive: true });

const server = spawn(
  process.execPath,
  [join(WEB_ROOT, "scripts", "serve-test.mjs"), ROOT, String(PORT)],
  { cwd: WEB_ROOT, stdio: ["ignore", "inherit", "inherit"] },
);

let browser;
try {
  await waitForServer();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await page.goto(BASE_URL + QUERY, { waitUntil: "commit" });
  // Заставка отдаётся в SSR-разметке, а `data-theme` ставится скриптом темы
  // через 30–250 мс после первого кадра. Снимаем кадр, когда тема уже
  // применена и заставка ещё непрозрачна — иначе ловим неотёсанный дефолт.
  await page.waitForFunction(
    () => {
      const splash = document.querySelector(".bg-splash");
      return (
        Boolean(splash) &&
        Boolean(document.documentElement.dataset.theme) &&
        getComputedStyle(splash).opacity === "1"
      );
    },
    undefined,
    { timeout: 30_000, polling: 25 },
  );
  // Смена темы идёт с transition (150–300 мс): без паузы кадр ловит
  // промежуточный цвет текста. Пауза короче таймера заставки (idle/2 с).
  await page.waitForTimeout(450);
  const state = await page.evaluate(() => {
    const splash = document.querySelector(".bg-splash");
    const box = splash?.getBoundingClientRect();
    const label = splash?.querySelector("div");
    return {
      theme: document.documentElement.dataset.theme ?? null,
      search: location.search,
      background: splash ? getComputedStyle(splash).backgroundColor : null,
      ink: label ? getComputedStyle(label).color : null,
      width: box?.width ?? 0,
      height: box?.height ?? 0,
      text: splash?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      markSize:
        splash?.querySelector("svg")?.getBoundingClientRect().width ?? 0,
    };
  });
  await page.screenshot({ path: OUT });
  console.log(
    `d5-splash.png 390×844${state.search}: тема ${state.theme}, фон ${state.background}, текст ${state.ink}, плашка ${state.width}×${state.height}, знак ${state.markSize}px, «${state.text}»`,
  );
} finally {
  await browser?.close();
  server.kill();
  rmSync(SITE, { recursive: true, force: true });
}
