#!/usr/bin/env node
// Кадры и замеры пробы Фазы 2 (/v2/probe3d/city/): земля/вода/зелень, плита,
// тени, pinch-зум, окна по фактическому размеру в пикселях.
//
//   node scripts/probe3d-city-phase2-shot.mjs [--headless] [--skip-pan]
//
// Что делает:
//  - поднимает статик-сервер на своём порту 4313 (scripts/serve-test.mjs);
//  - 1280×720 DPR1: p2-far / p2-mid / p2-near + p2-seam (шов тайлов на Яузе);
//  - 390×844 DPR2 (hasTouch): p2-phone; жест двумя пальцами → p2-pinch;
//  - по 120 кадров пана на LOD: среднее/p95 кадра, calls/треугольники в пане;
//  - пан туда-обратно 3×: геометрии/дома/буфер не должны расти;
//  - после pinch — драг одним пальцем: жест не конфликтует.
//
// Данные (634 МБ) не копируются: .shot2/puls-moskvy — junction на web/dist.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const ROOT = join(WEB_ROOT, ".shot2");
const SITE = join(ROOT, "puls-moskvy");
const PORT = Number(process.env.PROBE3D_CITY_PORT ?? 4313);
const PAGE_URL = `http://127.0.0.1:${PORT}/puls-moskvy/v2/probe3d/city/?debug=1`;
const SHOTS = join(WEB_ROOT, "shots", "poc3d");

const flags = process.argv.slice(2);
const headless = flags.includes("--headless");
const skipPan = flags.includes("--skip-pan");

/** LOD-точки кадра: одна точка центра, разная высота frustum (м). */
const LODS = [
  { id: "far", height: 4400, pan: 8, center: { cx: 0, cz: 900 } },
  { id: "mid", height: 760, pan: 12 },
  { id: "near", height: 170, pan: 2.6 },
];

/** Шов тайлов z14 9907/5120↔5121 — там реку Яузу режет нарезка. */
const SEAM = [96, 2855];

/** Долина Яузы южнее центра: там в кадр попадают вода и зелень. */
const WATER = [100, 2850];

const PHONE = { width: 390, height: 844, dpr: 2 };

/** Точка в координатах тайла → метры сцены (те же формулы, что projection.ts). */
function tilePointToMeters(z, tx, ty, extent, px, py) {
  const n = 2 ** z;
  const lon = 360 * ((tx + px / extent) / n) - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI;
  const mPerLon = 111320 * Math.cos((55.79004 * Math.PI) / 180);
  return [(lon - 37.69255) * mPerLon, -(lat - 55.79004) * 110540];
}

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
  // HUD обновляется в конце кадра — даём ему отрисоваться на новом виде.
  await page.waitForTimeout(340);
  await page.screenshot({ path: join(SHOTS, file) });
}

const fmt = (n) => Number(n).toLocaleString("ru-RU");

function logLine(tag, view, s, extra = {}) {
  const windowsOn = extra.windowsOn ?? s.windowsOn;
  console.log(
    `${tag} ${view.width}×${view.height}@${view.dpr}: дома=${fmt(s.buildings)} тайлов=${s.tiles} ` +
      `calls=${s.calls} tris=${fmt(s.triangles)} геом=${s.geometries} буфер=${s.bufferMB}МБ heap=${s.heapMB}МБ ` +
      `H=${s.heightM} окна=${s.windowPx}px/${windowsOn ? "вкл" : "выкл"} ` +
      `тени=${s.shadowsOn ? extra.shadowMap ?? "вкл" : "выкл"} ` +
      `зелень=${s.greenPolys} вода=${s.waterPolys}`,
  );
}

async function runDesktop(browser, report) {
  const view = { tag: "", width: 1280, height: 720, dpr: 1 };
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

  let peakHeap = 0;
  for (const lod of LODS) {
    await setView(page, lod.height, lod.center ?? { cx: 0, cz: 0 });
    await shot(page, `p2-${lod.id}.png`);
    const before = await snapshot(page);
    peakHeap = Math.max(peakHeap, before.heapMB);
    logLine(`p2-${lod.id}`, view, before);
    const result = await page.evaluate(
      ({ n, px }) => window.__probe3dCity.measure(n, { panX: px }),
      { n: 120, px: lod.pan },
    );
    logLine(`  в пане (${result.frames} кадров)`, view, { ...result, heightM: lod.height }, {
      shadowMap: before.shadowMap,
      windowsOn: result.windowMix > 0.5,
    });
    console.log(
      `  кадр: среднее ${result.frameMs} мс, p95 ${result.frameP95} мс, render ${result.renderMs} мс, ` +
        `fps ${result.fps}; calls в пане ${result.calls}, tris ${fmt(result.triangles)}`,
    );
    report.lods.push({ view, lod: lod.id, idle: before, measure: result });
    if (errors.length > 0) {
      console.log(`  ошибки консоли: ${errors.slice(0, 4).join(" | ")}`);
      errors.length = 0;
    }
  }

  // Шов нарезки на воде: река Яуза на границе z14 9907/5120↔5121.
  await page.evaluate(
    ({ h, c }) => window.__probe3dCity.setView({ height: h, cx: c[0], cz: c[1] }),
    { h: 300, c: SEAM },
  );
  await settle(page);
  await shot(page, "p2-seam.png");
  const seam = await snapshot(page);
  peakHeap = Math.max(peakHeap, seam.heapMB);
  console.log(
    `p2-seam (H=300, шов z14 9907/5120↔5121): вода=${seam.waterPolys} зелень=${seam.greenPolys} ` +
      `мировые тайлы=${seam.tiles} calls=${seam.calls} tris=${fmt(seam.triangles)}`,
  );
  report.seam = { at: SEAM, stats: seam };

  // Вода в кадре: долина Яузы южнее центра (в кадр H≤2200 она не попадает).
  await page.evaluate(
    ({ h, c }) => window.__probe3dCity.setView({ height: h, cx: c[0], cz: c[1] }),
    { h: 350, c: WATER },
  );
  await settle(page);
  await shot(page, "p2-water.png");
  const water = await snapshot(page);
  peakHeap = Math.max(peakHeap, water.heapMB);
  console.log(
    `p2-water (H=350, долина Яузы): вода=${water.waterPolys} зелень=${water.greenPolys} ` +
      `calls=${water.calls} tris=${fmt(water.triangles)} тени=${water.shadowsOn ? water.shadowMap : "выкл"}`,
  );
  report.water = { at: WATER, stats: water };

  // Падение без утечек: пан туда-обратно 3 раза на среднем LOD.
  if (!skipPan) {
    await setView(page, 760);
    const legs = [];
    for (let i = 0; i < 3; i++) {
      for (const dir of [1, -1]) {
        await page.evaluate((d) => window.__probe3dCity.panBy(1600 * d, 0), dir);
        await settle(page);
        const leg = await snapshot(page);
        peakHeap = Math.max(peakHeap, leg.heapMB);
        legs.push(leg);
      }
    }
    const geometries = legs.map((leg) => leg.geometries);
    const houses = legs.map((leg) => leg.buildings);
    const buffers = legs.map((leg) => leg.bufferMB);
    const areas = legs.map((leg) => `${leg.greenPolys}/${leg.waterPolys}`);
    const grown = geometries.at(-1) > geometries[0];
    console.log(
      `пан 3×: геометрий [${geometries.join(", ")}] дома [${houses.join(", ")}] ` +
        `буфер [${buffers.join(", ")}]МБ зелень/вода [${areas.join(", ")}]` +
        (grown ? " — РОСТ" : " — роста нет"),
    );
    report.pan = { geometries, houses, buffers, areas, grown };
  }

  // Ввод на десктопе: колесо с якорем + драг мышью.
  await setView(page, 2200);
  const beforeInput = await snapshot(page);
  await page.mouse.move(640, 360);
  await page.mouse.wheel(0, -700);
  await page.waitForTimeout(220);
  const afterZoom = await snapshot(page);
  await page.mouse.move(640, 360);
  await page.mouse.down();
  await page.mouse.move(780, 450, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(220);
  const afterDrag = await snapshot(page);
  const zoomOk = afterZoom.heightM < beforeInput.heightM * 0.85;
  const dragOk = afterDrag.centerX !== afterZoom.centerX || afterDrag.centerZ !== afterZoom.centerZ;
  console.log(
    `ввод 1280: колесо −700 → H ${beforeInput.heightM}→${afterZoom.heightM} м; ` +
      `драг 140×90 px → центр (${afterZoom.centerX},${afterZoom.centerZ})→(${afterDrag.centerX},${afterDrag.centerZ}) — ` +
      `${zoomOk && dragOk ? "ok" : "ПЛОХО"}`,
  );
  report.input = { zoomOk, dragOk };

  report.peakHeap = Math.max(report.peakHeap, peakHeap);
  await context.close();
}

async function runPhone(browser, report) {
  const context = await browser.newContext({
    viewport: { width: PHONE.width, height: PHONE.height },
    deviceScaleFactor: PHONE.dpr,
    hasTouch: true,
    isMobile: true,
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

  // Телефон: объём города, окна должны быть ВЫКЛЮЧЕНЫ (ячейка < 3 px).
  await setView(page, 760);
  await shot(page, "p2-phone.png");
  const phoneMid = await snapshot(page);
  logLine("p2-phone", PHONE, phoneMid);
  report.phone = { idle: phoneMid };
  report.peakHeap = Math.max(report.peakHeap, phoneMid.heapMB);

  // Порог окон: тот же телефон, но ближе — ячейка крупнее, окна включаются.
  await setView(page, 300);
  const phoneNear = await snapshot(page);
  console.log(
    `порог окон (390×844@2): H=760 → ${phoneMid.windowPx} px ${phoneMid.windowsOn ? "вкл" : "выкл"}; ` +
      `H=300 → ${phoneNear.windowPx} px ${phoneNear.windowsOn ? "вкл" : "выкл"} ` +
      `(mix ${phoneNear.windowMix})`,
  );
  report.threshold = { mid: { px: phoneMid.windowPx, mix: phoneMid.windowMix }, near: { px: phoneNear.windowPx, mix: phoneNear.windowMix } };

  // Pinch двумя пальцами через CDP: события доверенные (pointerType=touch).
  const cdp = await context.newCDPSession(page);
  const touch = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i, radiusX: 6, radiusY: 6, force: 1 })) });

  await setView(page, 760);
  const before = await snapshot(page);
  const cx = PHONE.width / 2;
  const cy = PHONE.height / 2;
  const startGap = 40;
  const endGap = 130;
  await touch("touchStart", [{ x: cx - startGap, y: cy }, { x: cx + startGap, y: cy }]);
  for (let step = 1; step <= 10; step++) {
    const gap = startGap + ((endGap - startGap) * step) / 10;
    await touch("touchMove", [{ x: cx - gap, y: cy }, { x: cx + gap, y: cy }]);
    await page.waitForTimeout(24);
  }
  await touch("touchEnd", []);
  await page.waitForTimeout(200);
  await settle(page);
  const after = await snapshot(page);
  await shot(page, "p2-pinch.png");
  const zoomFactor = before.heightM / Math.max(1, after.heightM);
  console.log(
    `pinch: H ${before.heightM} → ${after.heightM} м (×${zoomFactor.toFixed(2)}), ` +
      `центр (${before.centerX},${before.centerZ})→(${after.centerX},${after.centerZ}), ` +
      `жест ${after.heightM < before.heightM * 0.8 ? "сработал" : "НЕ сработал"}`,
  );
  report.pinch = { before: before.heightM, after: after.heightM, center: [before.centerX, before.centerZ], centerAfter: [after.centerX, after.centerZ] };

  // Конфликт с драгом: после pinch один палец двигает кадр, H не скачет.
  const beforeDrag = await snapshot(page);
  await touch("touchStart", [{ x: 120, y: 500 }]);
  for (let step = 1; step <= 8; step++) {
    await touch("touchMove", [{ x: 120 + step * 12, y: 500 - step * 6 }]);
    await page.waitForTimeout(20);
  }
  await touch("touchEnd", []);
  await page.waitForTimeout(200);
  const afterDrag = await snapshot(page);
  const dragOk = afterDrag.centerX !== beforeDrag.centerX || afterDrag.centerZ !== beforeDrag.centerZ;
  const heightStable = Math.abs(afterDrag.heightM - beforeDrag.heightM) <= 2;
  console.log(
    `драг после pinch: центр (${beforeDrag.centerX},${beforeDrag.centerZ})→(${afterDrag.centerX},${afterDrag.centerZ}), ` +
      `H ${beforeDrag.heightM}→${afterDrag.heightM} м — ${dragOk && heightStable ? "жест не конфликтует" : "ПЛОХО"}`,
  );
  report.drag = { dragOk, heightStable };

  report.peakHeap = Math.max(report.peakHeap, phoneMid.heapMB, after.heapMB, afterDrag.heapMB);
  if (errors.length > 0) console.log(`  ошибки консоли: ${errors.slice(0, 4).join(" | ")}`);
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

  const report = { lods: [], peakHeap: 0 };
  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch({
      headless,
      args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
    });
    await runDesktop(browser, report);
    await runPhone(browser, report);
    writeFileSync(join(SHOTS, "p2-report.json"), JSON.stringify(report, null, 2));
    console.log(`пик heap за прогон: ${report.peakHeap} МБ`);
    const farCalls = report.lods.find((item) => item.lod === "far")?.idle.calls ?? 0;
    console.log(`готово: p2-far/mid/near/phone/pinch/seam в web/shots/poc3d; calls far=${farCalls}`);
  } finally {
    await browser?.close();
    server.kill();
  }
}

await main();
