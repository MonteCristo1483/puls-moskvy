#!/usr/bin/env node
// Кадры и замеры пробы Фазы 1 (/v2/probe3d/city/): стриминг тайлов, батчинг,
// LOD по зуму.
//
//   node scripts/probe3d-city-shot.mjs [--headless] [--skip-pan]
//
// Что делает:
//  - поднимает статик-сервер на своём порту 4312 (scripts/serve-test.mjs);
//  - 1280×720 DPR1 и 390×844 DPR2, один центр (Матросская Тишина):
//    lod-far (2D-план), lod-mid (объём), lod-near (окна), lod-transition;
//  - ?debug=1 — HUD в кадре: числа снимаются одним кадром;
//  - 120 кадров непрерывного пана на каждый LOD: среднее и p95 кадра;
//  - тайминги построения тайлов (fetch/parse/geometry p50/p95);
//  - пан туда-обратно 5 раз: геометрии/дома/буфер не должны расти.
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
const PORT = Number(process.env.PROBE3D_CITY_PORT ?? 4312);
const PAGE_URL = `http://127.0.0.1:${PORT}/puls-moskvy/v2/probe3d/city/?debug=1`;
const SHOTS = join(WEB_ROOT, "shots", "poc3d");

const flags = process.argv.slice(2);
const headless = flags.includes("--headless");
const skipPan = flags.includes("--skip-pan");

/** LOD-точки кадра: одна и та же точка центра, разная высота frustum. */
const LODS = [
  { id: "far", height: 2200, expect: "2D-план" },
  { id: "transition", height: 1300, expect: "переход" },
  { id: "mid", height: 760, expect: "объём" },
  { id: "near", height: 170, expect: "окна" },
];

const VIEWS = [
  { tag: "", width: 1280, height: 720, dpr: 1 },
  { tag: "-390", width: 390, height: 844, dpr: 2 },
];

/** Пан на кадр в замере: ~2 с непрерывного движения на каждом LOD. */
const PAN_PER_FRAME = { far: 36, transition: 22, mid: 12, near: 2.6 };

/** Точка в координатах тайла → метры сцены (те же формулы, что в projection.ts). */
function tilePointToMeters(z, tx, ty, extent, px, py) {
  const n = 2 ** z;
  const lon = (360 * ((tx + px / extent) / n)) - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI;
  const mPerLon = 111320 * Math.cos((55.79004 * Math.PI) / 180);
  return [(lon - 37.69255) * mPerLon, -(lat - 55.79004) * 110540];
}

/** Середина восточной границы тайла z14 9907/5118 — проверка шва нарезки. */
const SEAM = tilePointToMeters(14, 9907, 5118, 16384, 16384, 8192);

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
    () => Boolean(window.__probe3dCity && (window.__probe3dCity.ready === true || window.__probe3dCity.error)),
    undefined,
    { timeout: 120_000 },
  );
  const error = await page.evaluate(() => window.__probe3dCity?.error ?? null);
  if (error) throw new Error(`сцена упала: ${error}`);
}

async function settle(page) {
  await page.evaluate(() => window.__probe3dCity.waitForStream());
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))),
  );
}

async function setView(page, height, center = { cx: 0, cz: 0 }) {
  await page.evaluate(
    ({ h, c }) => window.__probe3dCity.setView({ height: h, cx: c.cx, cz: c.cz }),
    { h: height, c: center },
  );
  await settle(page);
}

async function snapshot(page) {
  return page.evaluate(() => window.__probe3dCity.snapshot());
}

async function shot(page, file) {
  // Дать HUD обновиться на новом виде (onStats идёт с задержкой кадра).
  await page.waitForTimeout(320);
  await page.screenshot({ path: join(SHOTS, file) });
}

async function measure(page, frames, panX) {
  return page.evaluate(
    ({ n, px }) => window.__probe3dCity.measure(n, { panX: px }),
    { n: frames, px: panX },
  );
}

function fmtMb(bytes) {
  return (bytes / 1024 / 1024).toFixed(1);
}

async function runView(browser, view, report) {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: view.dpr,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  await page.goto(PAGE_URL, { waitUntil: "load" });
  await waitForScene(page);
  await settle(page);

  for (const lod of LODS) {
    await setView(page, lod.height);
    await shot(page, `lod-${lod.id}${view.tag}.png`);
    const before = await snapshot(page);
    const result = await measure(page, 120, PAN_PER_FRAME[lod.id]);
    const timings = await page.evaluate(() => window.__probe3dCity.tileTimings());
    report.push({ view, lod, before, result, timings });
    console.log(
      `${view.width}×${view.height}@${view.dpr} ${lod.id}: дома=${before.buildings} тайлов=${before.tiles} ` +
        `calls=${before.calls} tris=${before.triangles} геом=${before.geometries} ` +
        `кадр=${result.frameMs}мс p95=${result.frameP95}мс render=${result.renderMs}мс tex=${result.textures} ` +
        `буфер=${before.bufferMB}МБ heap=${before.heapMB}МБ LOD(h=${lod.height}: ${before.heightMix}/${before.windowMix}) ` +
        `в пане calls=${result.calls} tris=${result.triangles} геом=${result.geometries} безкрыш=${before.noRoof}`,
    );
    if (errors.length > 0) {
      console.log(`  ошибки консоли: ${errors.slice(0, 4).join(" | ")}`);
      errors.length = 0;
    }
  }

  // Шов нарезки: смотрим ровно на границу тайлов z14 — там, где MVT режет дома.
  if (view.width >= 1280) {
    await page.evaluate(
      ({ h, c }) => window.__probe3dCity.setView({ height: h, cx: c[0], cz: c[1] }),
      { h: 300, c: SEAM },
    );
    await settle(page);
    await shot(page, "lod-seam.png");
    console.log(`шов тайла z14: проверен кадром lod-seam.png (H=300 м)`);
  }

  // Падение без утечек: пан туда-обратно 5 раз на среднем LOD.
  if (!skipPan) {
    await setView(page, 760);
    const legs = [];
    for (let i = 0; i < 5; i++) {
      for (const dir of [1, -1]) {
        await page.evaluate((d) => window.__probe3dCity.panBy(1600 * d, 0), dir);
        await settle(page);
        legs.push(await snapshot(page));
      }
    }
    const geometries = legs.map((leg) => leg.geometries);
    const houses = legs.map((leg) => leg.buildings);
    const buffers = legs.map((leg) => leg.bufferMB);
    const heaps = legs.map((leg) => leg.heapMB);
    // Рост = больше геометрий в конце, чем в начале. Постоянное число — норма.
    const grown = geometries.at(-1) > geometries[0];
    console.log(
      `${view.width}×${view.height}: пан 5× → геометрий [${geometries.join(", ")}] ` +
        `дома [${houses.join(", ")}] буфер [${buffers.join(", ")}]МБ heap [${heaps.join(", ")}]МБ` +
        (grown ? " — РОСТ" : " — роста нет"),
    );
    report.push({ view, pan: { geometries, houses, buffers, heaps, grown } });
  }

  // Ввод: зум колесом (с якорем под курсором) и пан драгом — как просил владелец.
  if (view.width >= 1280) {
    await setView(page, 2200);
    const beforeInput = await snapshot(page);
    await page.mouse.move(view.width / 2, view.height / 2);
    await page.mouse.wheel(0, -700);
    await page.waitForTimeout(200);
    const afterZoom = await snapshot(page);
    await page.mouse.move(view.width / 2, view.height / 2);
    await page.mouse.down();
    await page.mouse.move(view.width / 2 + 140, view.height / 2 + 90, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    const afterDrag = await snapshot(page);
    console.log(
      `ввод 1280: колесо −700 → H ${beforeInput.heightM}→${afterZoom.heightM} м, LOD ${afterZoom.heightMix}/${afterZoom.windowMix}; ` +
        `драг 140×90 px → центр (${beforeInput.centerX},${beforeInput.centerZ})→(${afterDrag.centerX},${afterDrag.centerZ})`,
    );
    const zoomOk = afterZoom.heightM < beforeInput.heightM * 0.85;
    const dragOk = afterDrag.centerX !== afterZoom.centerX || afterDrag.centerZ !== afterZoom.centerZ;
    if (!zoomOk || !dragOk) {
      console.log(`  ввод: ПЛОХО — зум=${zoomOk ? "ок" : "не меняется"}, драг=${dragOk ? "ок" : "не двигает"}`);
      process.exitCode = 1;
    }
  }

  await context.close();
}

async function main() {
  if (!existsSync(join(DIST, "v2", "probe3d", "city", "index.html"))) {
    console.error("Нет dist/v2/probe3d/city/ — сначала npm run build (webpack).");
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

  const report = [];
  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch({
      headless,
      args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
    });

    for (const view of VIEWS) await runView(browser, view, report);

    // Сводка по тайлам (за весь прогон, последний LOD последнего вьюпорта).
    const last = report.filter((item) => item.timings).at(-1);
    if (last) {
      const t = last.timings;
      console.log(
        `тайлы: построено=${t.built} выгружено=${t.evicted} запросов=${t.requests} ` +
          `fetch p50/p95=${t.fetchP50}/${t.fetchP95}мс parse=${t.parseP50}/${t.parseP95}мс ` +
          `геометрия=${t.buildP50}/${t.buildP95}мс всего=${t.totalP50}/${t.totalP95}мс`,
      );
    }

    const far1280 = report.find((item) => item.lod?.id === "far" && item.view.width === 1280);
    if (far1280) {
      const ok = far1280.before.buildings >= 5000 && far1280.before.tiles >= 8;
      console.log(
        `ворота Фазы 1 (1280 far): дома=${far1280.before.buildings} (≥5000), ` +
          `тайлов=${far1280.before.tiles} (≥8) — ${ok ? "ok" : "НЕ ПРОШЛИ"}`,
      );
      if (!ok) process.exitCode = 1;
    }
  } finally {
    await browser?.close();
    server.kill();
  }
}

await main();
