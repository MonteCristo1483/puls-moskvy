#!/usr/bin/env node
// Кадры и замеры пробы Фазы 2b (/v2/probe3d/city/): дороги из basemap,
// окна с крупным шагом на телефоне, толстый торец плиты на городском
// масштабе, DOM-выноски.
//
//   node scripts/probe3d-city-phase2b-shot.mjs [--headless] [--skip-pan]
//
// Что снимает (1280×720 DPR1): p2b-far / p2b-mid / p2b-near / p2b-closeup-300m;
// телефон 390×844 DPR2: p2b-phone.
// Числа: calls/треугольники на трёх LOD, кадр среднее/p95 по 120 кадров пана,
// тайлы, буфер, heap, px ячейки окна (1280 и 390) до/после, px торца плиты,
// период hazard, число выносок и контраст плашки.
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
const PORT = Number(process.env.PROBE3D_CITY_PORT ?? 4314);
const PAGE_URL = `http://127.0.0.1:${PORT}/puls-moskvy/v2/probe3d/city/?debug=1`;
const SHOTS = join(WEB_ROOT, "shots", "poc3d");

const flags = process.argv.slice(2);
const headless = flags.includes("--headless");
const skipPan = flags.includes("--skip-pan");

/** LOD-точки: высота frustum (м) и центр кадра (м) — центры выбраны так,
 *  чтобы в кадр попадали подписанные объекты (Матросская Тишина, квартал). */
const LODS = [
  { id: "far", height: 4400, pan: 8, center: { cx: 0, cz: 900 } },
  { id: "mid", height: 760, pan: 12, center: { cx: 300, cz: 200 } },
  { id: "near", height: 170, pan: 2.6, center: { cx: 100, cz: 50 } },
];

/** Крупный квартал с подписью: пятно 20 025 м², 24 м, у Сокольнической площади. */
const CLOSEUP = { height: 300, cx: 539, cz: 506 };

const PHONE = { width: 390, height: 844, dpr: 2 };
/** Центр телефонного кадра: Матросская Тишина и квартал в одном кадре. */
const PHONE_CENTER = { cx: 325, cz: 240 };

/** Контраст по WCAG: (L1+0.05)/(L2+0.05), sRGB → линейное. */
function contrast(hexA, hexB) {
  const lum = (hex) => {
    const value = hex.replace("#", "");
    const channels = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16) / 255);
    const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = lum(hexA);
  const b = lum(hexB);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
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

const snapshot = (page) => page.evaluate(() => window.__probe3dCity.snapshot());

async function shot(page, file) {
  // HUD обновляется в конце кадра — даём ему отрисоваться на новом виде.
  await page.waitForTimeout(340);
  await page.screenshot({ path: join(SHOTS, file) });
}

/** Что реально в сцене: меши дорог, выносок в DOM, размеры плашек. */
async function sceneProbe(page) {
  return page.evaluate(() => {
    const scene = window.__probe3dCity.debug.scene;
    let roadMeshes = 0;
    let roadTriangles = 0;
    scene.traverse((object) => {
      if (!object.name?.startsWith("tile-road-")) return;
      roadMeshes++;
      const geometry = object.geometry;
      if (!geometry) return;
      const index = geometry.getIndex();
      const position = geometry.getAttribute("position");
      roadTriangles += index ? index.count / 3 : position ? position.count / 3 : 0;
    });
    const plates = [...document.querySelectorAll(".city-label__plate")];
    const dots = [...document.querySelectorAll(".city-label__dot")];
    const lines = [...document.querySelectorAll(".city-label__line")];
    const visible = plates.filter((plate) => {
      const box = plate.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && plate.closest(".city-label").style.display !== "none";
    });
    const style = plates[0] ? getComputedStyle(plates[0]) : null;
    return {
      roadMeshes,
      roadTriangles: Math.round(roadTriangles),
      labels: plates.length,
      labelsVisible: visible.length,
      dots: dots.length,
      leaders: lines.length,
      fontSize: style ? parseFloat(style.fontSize) : 0,
      plateBg: style ? style.backgroundColor : "",
      plateColor: style ? style.color : "",
      pointerEvents: plates[0] ? getComputedStyle(document.querySelector(".city-labels")).pointerEvents : "",
      zIndex: plates[0] ? getComputedStyle(document.querySelector(".city-labels")).zIndex : "",
      texts: plates.map((plate) => plate.textContent),
    };
  });
}

const fmt = (n) => Number(n).toLocaleString("ru-RU");

function logIdle(tag, view, s) {
  const windowsOn = s.windowsOn ?? s.windowMix > 0.5;
  const roadMB = s.roadMB === undefined ? "" : `/${s.roadMB}МБ`;
  const labels = s.labels === undefined ? `${s.labelsVisible ?? 0}` : `${s.labelsVisible ?? 0}/${s.labels}`;
  console.log(
    `${tag} ${view.width}×${view.height}@${view.dpr}: дома=${fmt(s.buildings)} тайлов=${s.tiles} ` +
      `calls=${s.calls} tris=${fmt(s.triangles)} геом=${s.geometries} буфер=${s.bufferMB}МБ heap=${s.heapMB}МБ ` +
      `H=${s.heightM} окна=${s.windowPx}→${s.windowPxEff}px×${s.windowStretch} ${windowsOn ? "вкл" : "выкл"} ` +
      `дороги=${s.roads}${roadMB} плита=${s.plateM}м=${s.platePx}px hazard=${s.hazardPx}px ` +
      `зелень=${s.greenPolys} вода=${s.waterPolys} выносок=${labels}`,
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
    await shot(page, `p2b-${lod.id}.png`);
    const before = await snapshot(page);
    peakHeap = Math.max(peakHeap, before.heapMB);
    logIdle(`p2b-${lod.id}`, view, before);
    const scene = await sceneProbe(page);
    console.log(
      `  сцена: мешей дорог ${scene.roadMeshes}, их треугольников ${fmt(scene.roadTriangles)}; ` +
        `выносок ${scene.labelsVisible}/${scene.labels}, кегль ${scene.fontSize} px, ` +
        `фон ${scene.plateBg} / текст ${scene.plateColor}, pointer-events ${scene.pointerEvents}, z-index ${scene.zIndex}`,
    );
    if (lod.id === "far") {
      const ratio = contrast("#0B0B0C", "#FFFFFF");
      console.log(
        `  контраст плашки: ${ratio.toFixed(2)}:1 (порог 4.5:1) · выноски: ${scene.texts.join(", ")}`,
      );
      report.labels = { ...scene, contrast: Number(ratio.toFixed(2)) };
    }
    const result = await page.evaluate(
      ({ n, px }) => window.__probe3dCity.measure(n, { panX: px }),
      { n: 120, px: lod.pan },
    );
    logIdle(`  в пане (${result.frames} кадров)`, view, { ...result, heightM: lod.height });
    console.log(
      `  кадр: среднее ${result.frameMs} мс, p95 ${result.frameP95} мс, render ${result.renderMs} мс, ` +
        `fps ${result.fps}; calls ${result.calls}, tris ${fmt(result.triangles)}`,
    );
    report.lods.push({ lod: lod.id, idle: before, measure: result, scene });
    if (errors.length > 0) {
      console.log(`  ошибки консоли: ${errors.slice(0, 4).join(" | ")}`);
      errors.length = 0;
    }
  }

  // Крупный квартал: окна и дороги вблизи.
  await setView(page, CLOSEUP.height, { cx: CLOSEUP.cx, cz: CLOSEUP.cz });
  await shot(page, "p2b-closeup-300m.png");
  const closeup = await snapshot(page);
  logIdle("p2b-closeup-300m", view, closeup);
  const closeupScene = await sceneProbe(page);
  console.log(
    `  выносок в кадре ${closeupScene.labelsVisible}/${closeupScene.labels}: ${closeupScene.texts.join(", ")}`,
  );
  report.closeup = { idle: closeup, scene: closeupScene };

  if (!skipPan) {
    // Пан туда-обратно 3×: геометрии/дома/буфер не должны расти.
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
    const roads = legs.map((leg) => leg.roads);
    const grown = geometries.at(-1) > geometries[0];
    console.log(
      `пан 3×: геометрий [${geometries.join(", ")}] дома [${houses.join(", ")}] буфер [${buffers.join(", ")}]МБ ` +
        `дороги [${roads.join(", ")}]` +
        (grown ? " — РОСТ" : " — роста нет"),
    );
    report.pan = { geometries, houses, buffers, roads, grown };
  }

  report.peakHeap = Math.max(report.peakHeap, peakHeap);
  await context.close();
}

async function runPhone(browser, report) {
  const view = { width: PHONE.width, height: PHONE.height, dpr: PHONE.dpr };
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

  // H=760 — тот же кадр, где в Фазе 2 было «окна 2.54 px выкл».
  await setView(page, 760, PHONE_CENTER);
  await shot(page, "p2b-phone.png");
  const phoneMid = await snapshot(page);
  logIdle("p2b-phone", view, phoneMid);
  const phoneScene = await sceneProbe(page);
  console.log(
    `  телефон: выносок ${phoneScene.labelsVisible}/${phoneScene.labels}, кегль ${phoneScene.fontSize} px, ` +
      `мешей дорог ${phoneScene.roadMeshes}`,
  );
  const measure = await page.evaluate(
    ({ n, px }) => window.__probe3dCity.measure(n, { panX: px }),
    { n: 120, px: 6 },
  );
  logIdle(`  в пане (${measure.frames} кадров)`, view, { ...measure, heightM: 760 });
  console.log(
    `  кадр: среднее ${measure.frameMs} мс, p95 ${measure.frameP95} мс, fps ${measure.fps}; ` +
      `calls ${measure.calls}, tris ${fmt(measure.triangles)}`,
  );
  report.phone = { idle: phoneMid, measure, scene: phoneScene };

  // Где окна начинают выключаться: шаг уже ×3, дальше ячейка < 3 px.
  const threshold = [];
  for (const height of [420, 300, 220]) {
    await setView(page, height);
    const phoneNear = await snapshot(page);
    threshold.push({ height, px: phoneNear.windowPx, eff: phoneNear.windowPxEff, mix: phoneNear.windowMix, on: phoneNear.windowsOn });
    console.log(
      `  порог окон (390×844@2): H=${height} → ${phoneNear.windowPx} px ×${phoneNear.windowStretch} = ` +
        `${phoneNear.windowPxEff} px, mix ${phoneNear.windowMix} — ${phoneNear.windowsOn ? "вкл" : "выкл"}`,
    );
  }
  report.phoneThreshold = threshold;

  report.peakHeap = Math.max(report.peakHeap, phoneMid.heapMB);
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

  const server = spawn(process.execPath, [join(WEB_ROOT, "scripts", "serve-test.mjs"), ROOT, String(PORT)], {
    cwd: WEB_ROOT,
    stdio: ["ignore", "inherit", "inherit"],
  });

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
    writeFileSync(join(SHOTS, "p2b-report.json"), JSON.stringify(report, null, 2));
    console.log(`пик heap за прогон: ${report.peakHeap} МБ`);
    const far = report.lods.find((item) => item.lod === "far")?.idle.calls ?? 0;
    console.log(`готово: p2b-far/mid/near/closeup/phone в web/shots/poc3d; calls far=${far}`);
  } finally {
    await browser?.close();
    server.kill();
  }
}

await main();
