#!/usr/bin/env node
// Кадры плиты-контура города (web/shots/plate-city/) и числа для отчёта.
//
//   node scripts/plate-city-shots.mjs
//
// Сервер поднимается отдельно (страница статического экспорта):
//   Start-Process node scripts/serve-test.mjs "<abs web>" 8815
//   PLATE_BASE=http://127.0.0.1:8815 node scripts/plate-city-shots.mjs
//
// Что снимает: четыре вида (город целиком, H=30 000, H=5 000, квартал H=760)
// в двух размерах — 390×844 DPR2 и 1280×720 DPR1. Числа: площадь верхней
// грани, вершины/треугольники, углы и hazard-маячки, толщина торца, fps/p95
// по 90 кадров пана. Результат — report.json и gallery.html рядом с кадрами.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots", "plate-city");
const BASE = process.env.PLATE_BASE ?? "http://127.0.0.1:8815";
const PAGE = `${BASE}/puls-moskvy/v2/probe3d/city/?debug=1`;
const TAG = process.env.PLATE_TAG ?? "plate";
const NOTE = process.env.PLATE_NOTE ?? "";
const SHA = process.env.PLATE_SHA ?? "";

const VIEWPORTS = [
  { id: "phone", width: 390, height: 844, dpr: 2, touch: true },
  { id: "desktop", width: 1280, height: 720, dpr: 1, touch: false },
];

/**
 * Высоты кадра, м. Город целиком — на пределе камеры 56 000 (MAX_VIEW_HEIGHT
 * из feat/city-extent: bbox города 97,2 км / 1,732 ≈ 56 км); на 30 000 видна
 * только часть плиты.
 */
const VIEWS = [
  { id: "city", label: "город на плите целиком", height: 56000, center: "plate", pan: 240 },
  { id: "h30000", label: "город, H = 30 000 м", height: 30000, center: [0, 0], pan: 120 },
  { id: "h5000", label: "средний план, H = 5 000 м", height: 5000, center: [0, 0], pan: 20 },
  { id: "edge", label: "кромка плиты, H = 5 000 м", height: 5000, center: "edge", pan: 20 },
  { id: "h760", label: "квартал, H = 760 м", height: 760, center: [0, 0], pan: 4 },
];

async function waitForScene(page) {
  await page.waitForFunction(
    () => Boolean(window.__probe3dCity && (window.__probe3dCity.ready === true || window.__probe3dCity.error)),
    undefined,
    { timeout: 120_000 },
  );
  const error = await page.evaluate(() => window.__probe3dCity?.error ?? null);
  if (error) throw new Error(`сцена упала: ${error}`);
}

const settle = (page) =>
  page.evaluate(async () => {
    await window.__probe3dCity.waitForStream();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
  });

/** Проба принимает ОДИН объект: { cx, cz, height } (обёртка над контрактом). */
const setView = async (page, center, height) => {
  await page.evaluate(
    ({ c, h }) => window.__probe3dCity.setView({ cx: c[0], cz: c[1], height: h }),
    { c: center, h: height },
  );
  // Перелёт ~620 мс: ждём его конца, иначе кадр ловится на середине пути.
  await page.waitForFunction(() => window.__probe3dCity.currentView().settled === true, undefined, {
    timeout: 30_000,
  });
  await settle(page);
};

const plateStats = (page) =>
  page.evaluate(() => window.__probe3dCity.debug.scene.getObjectByName("plate")?.userData?.plate?.stats?.() ?? null);

/** Экранный bbox плиты в CSS px: видно, влезает ли она в кадр. */
const screenPlate = (page) =>
  page.evaluate(() => {
    const handle = window.__probe3dCity;
    const camera = handle.debug.camera;
    const scene = handle.debug.scene;
    const top = scene.getObjectByName("plate-top");
    const pos = top.geometry.getAttribute("position");
    const vec = camera.position.clone();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      vec.set(pos.getX(i), pos.getY(i), pos.getZ(i)).project(camera);
      const x = (vec.x * 0.5 + 0.5) * window.innerWidth;
      const y = (-vec.y * 0.5 + 0.5) * window.innerHeight;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { minX, maxX, minY, maxY, width: window.innerWidth, height: window.innerHeight };
  });

const snapshot = (page) => page.evaluate(() => window.__probe3dCity.snapshot());

async function gpuName(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const gl = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "n/a";
  });
}

const round1 = (n) => Math.round(n * 10) / 10;

async function runViewport(browser, viewport, report) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.dpr,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(PAGE, { waitUntil: "load" });
  await waitForScene(page);
  await settle(page);

  const gpu = await gpuName(page);
  const plate = await plateStats(page);
  console.log(
    `[${viewport.id}] плита: колец ${plate.rings}, точек ${plate.points}, верх ${plate.topTriangles} тр., ` +
      `плоскость ${(plate.areaM2 / 1e6).toFixed(2)} км², углов ${plate.corners}, маячков ${plate.beacons}, ` +
      `hazard ${(plate.hazardM / 1000).toFixed(1)} км из ${(plate.perimeterM / 1000).toFixed(1)} км`,
  );
  console.log(`[${viewport.id}] GPU: ${gpu}`);

  const plateBounds = await page.evaluate(
    () => window.__probe3dCity.debug.scene.getObjectByName("plate")?.userData?.plate?.stats().bounds,
  );
  const plateCenter = [(plateBounds.minX + plateBounds.maxX) / 2, (plateBounds.minZ + plateBounds.maxZ) / 2];
  for (const view of VIEWS) {
    // "edge" — кромка плиты: юг контура (там же, где маска города).
    const center =
      view.center === "plate"
        ? plateCenter
        : view.center === "edge"
          ? [plateCenter[0], plateBounds.maxZ - 6000]
          : view.center;
    const target = { height: view.height, center };
    await setView(page, target.center, target.height);
    await page.waitForTimeout(320);
    const screen = await screenPlate(page);
    const file = `${TAG}-${view.id}-${viewport.width}x${viewport.height}.png`;
    await page.screenshot({ path: join(SHOTS, file) });
    const before = await snapshot(page);
    const measured = await page.evaluate(
      ({ n, px }) => window.__probe3dCity.measure(n, { panX: px }),
      { n: 90, px: view.pan },
    );
    const entry = {
      id: view.id,
      label: view.label,
      height: target.height,
      center: target.center,
      file,
      imagePx: [viewport.width * viewport.dpr, viewport.height * viewport.dpr],
      /** Экранный bbox плиты: видно, влезает ли она в кадр целиком. */
      screen: {
        x0: Math.round(screen.minX),
        x1: Math.round(screen.maxX),
        y0: Math.round(screen.minY),
        y1: Math.round(screen.maxY),
        width: screen.width,
        height: screen.height,
      },
      idle: {
        plateM: before.plateM,
        platePx: before.platePx,
        hazardPx: before.hazardPx,
        buildings: before.buildings,
        tiles: before.tiles,
        triangles: before.triangles,
        calls: before.calls,
        heightM: before.heightM,
      },
      measure: {
        fps: measured.fps,
        frameMs: measured.frameMs,
        p95: measured.frameP95,
        renderMs: measured.renderMs,
        triangles: measured.triangles,
        calls: measured.calls,
      },
    };
    console.log(
      `[${viewport.id}] ${view.id} H=${target.height}: fps ${measured.fps}, кадр ${measured.frameMs} мс, ` +
        `p95 ${measured.frameP95} мс, торец ${before.plateM} м = ${before.platePx} px, ` +
        `hazard ${before.hazardPx} px, дома ${before.buildings}, tris ${measured.triangles}, calls ${measured.calls}, ` +
        `плита на экране ${Math.round(screen.maxX - screen.minX)}×${Math.round(screen.maxY - screen.minY)} px ` +
        `(кадр ${screen.width}×${screen.height})`,
    );
    report.views.push({ viewport: viewport.id, ...entry });
  }
  report.errors.push(...errors.slice(0, 5));
  report.gpu = gpu;
  report.plate = plate;
  await context.close();
}

/* ---------------------------------------------------------------- галерея */

const fmtNum = (n) => Number(n).toLocaleString("ru-RU");

function viewRows(views) {
  return views
    .map((v) => {
      const asked = v.height !== v.idle.heightM ? ` (запрошено ${fmtNum(v.height)})` : "";
      const w = Math.round(v.screen.x1 - v.screen.x0);
      const h = Math.round(v.screen.y1 - v.screen.y0);
      const fits = v.screen.x0 >= 0 && v.screen.y0 >= 0 && v.screen.x1 <= v.screen.width && v.screen.y1 <= v.screen.height;
      return (
        `<tr><td>${v.viewport}</td><td>${v.label}</td><td>${fmtNum(v.idle.heightM)}${asked}</td>` +
        `<td>${v.idle.plateM}</td><td>${v.idle.platePx}</td><td>${v.idle.hazardPx}</td>` +
        `<td>${v.measure.fps}</td><td>${v.measure.p95}</td><td>${fmtNum(v.idle.triangles)}</td>` +
        `<td>${v.idle.calls}</td>` +
        `<td>${fmtNum(w)}×${fmtNum(h)}${fits ? "" : ` <b>×</b> ${v.screen.width}×${v.screen.height}`}</td></tr>`
      );
    })
    .join("");
}

function viewCards(views) {
  return views
    .map(
      (v) =>
        `<figure><a href="${v.file}"><img src="${v.file}" alt="${v.label}"></a>` +
        `<figcaption>${v.viewport} · ${v.label} · H ${fmtNum(v.idle.heightM)} м · ` +
        `торец ${v.idle.plateM} м / ${v.idle.platePx} px · ${v.measure.fps} fps · p95 ${v.measure.p95} мс</figcaption></figure>`,
    )
    .join("");
}

function gallery(reports) {
  const first = reports[0];
  const plate = first.plate;
  const km = (m) => (m / 1000).toFixed(1);
  const sections = reports
    .map(
      (report) => `<section>
<h2>${report.title}</h2>
${report.note ? `<div class="note">${report.note}</div>` : ""}
<table><thead><tr><th>экран</th><th>вид</th><th>H, м (факт)</th><th>торец, м</th><th>торец, px</th>
<th>hazard, px</th><th>fps</th><th>p95, мс</th><th>треугольники</th><th>calls</th><th>плита на экране, px (× — не влезла в кадр)</th></tr></thead>
<tbody>${viewRows(report.views)}</tbody></table>
<p class="lead">GPU: ${report.gpu ?? "n/a"} · замер: 90 кадров пана после догрузки тайлов.</p>
<div class="grid">${viewCards(report.views)}</div>
</section>`,
    )
    .join("");
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Плита — контур Москвы</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root { --paper:#F2F1EC; --ink:#0B0B0C; --mute:#6b6a64; --hazard:#F2671B; }
  * { box-sizing:border-box }
  body { margin:0; padding:28px 20px 60px; background:var(--paper); color:var(--ink);
         font:14px/1.5 ui-monospace, "SF Mono", "Cascadia Mono", Menlo, monospace; }
  h1 { font-size:20px; margin:0 0 4px; letter-spacing:-0.01em }
  h2 { font-size:15px; margin:30px 0 10px; text-transform:uppercase; letter-spacing:.08em; color:var(--mute) }
  .lead { margin:0 0 18px; color:var(--mute); max-width:90ch }
  .note { border-left:3px solid var(--hazard); padding:8px 12px; margin:14px 0; background:#fff8f3; max-width:110ch }
  table { border-collapse:collapse; width:100%; margin:6px 0 4px; font-size:13px }
  th,td { text-align:left; padding:5px 8px; border-bottom:1px solid #d9d7cf; vertical-align:top }
  th { color:var(--mute); font-weight:400; text-transform:uppercase; letter-spacing:.06em; font-size:11px }
  .facts { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:10px; margin:10px 0 0 }
  .fact { border:1px solid #d9d7cf; background:#fff; padding:10px 12px }
  .fact b { display:block; font-size:19px; font-weight:500 }
  .fact span { color:var(--mute); font-size:12px }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:16px }
  figure { margin:0; border:1px solid #d9d7cf; background:#fff }
  figure img { display:block; width:100%; height:auto }
  figcaption { padding:7px 10px; font-size:12px; color:var(--mute) }
</style></head><body>
<h1>Плита-основание — контур Москвы</h1>
<p class="lead">Плита 3D-сцены: верх — триангуляция контура <code>moskva-outline.geojson</code>
(${fmtNum(plate.points)} точек, один внешний ринг), торец ~1 % наибольшего размера плиты в зажиме 14…600 м,
hazard-маячки от углов контура. ${first.sha ? `Ветка <code>feat/plate-city</code>, коммит <code>${first.sha}</code>. ` : ""}
Сцена: <code>/v2/probe3d/city/</code>.</p>
<div class="facts">
  <div class="fact"><b>${(plate.areaM2 / 1e6).toFixed(2)} км²</b><span>площадь верхней грани (сумма треугольников)</span></div>
  <div class="fact"><b>${fmtNum(plate.topTriangles)}</b><span>треугольников верха, ${fmtNum(plate.points)} точек</span></div>
  <div class="fact"><b>${plate.corners}</b><span>углов контура (поворот &gt; 25°, локальный максимум ±1200 м)</span></div>
  <div class="fact"><b>${plate.beacons}</b><span>hazard-маячков (2 на угол)</span></div>
  <div class="fact"><b>${km(plate.hazardM)} км</b><span>контура занято hazard-маячками из ${km(plate.perimeterM)} км</span></div>
  <div class="fact"><b>${plate.rings}</b><span>кольцо в плите (эксклавы — следующим шагом)</span></div>
</div>
${sections}
</body></html>`;
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  if (process.env.PLATE_GALLERY_ONLY === "1") {
    const names = readdirSync(SHOTS)
      .filter((name) => /^report-.+\.json$/.test(name))
      .sort();
    const reports = names.map((name) => JSON.parse(readFileSync(join(SHOTS, name), "utf8")));
    writeFileSync(join(SHOTS, "gallery.html"), gallery(reports));
    console.log(`галерея: ${names.join(", ")} → ${SHOTS}\\gallery.html`);
    return;
  }
  const report = {
    tag: TAG,
    title: process.env.PLATE_TITLE ?? "Ветка feat/plate-city: как есть",
    note: NOTE,
    sha: SHA,
    views: [],
    errors: [],
    gpu: null,
    plate: null,
  };
  const browser = await chromium.launch({
    // По умолчанию — окно с настоящим GPU (в headless Chromium WebGL уходит в
    // SwiftShader и fps врёт). `PLATE_HEADLESS=1` — принудительный headless.
    headless: process.env.PLATE_HEADLESS === "1",
    args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
  });
  try {
    for (const viewport of VIEWPORTS) await runViewport(browser, viewport, report);
  } finally {
    await browser.close();
  }
  writeFileSync(join(SHOTS, `report-${TAG}.json`), JSON.stringify(report, null, 2));
  const worst = Math.max(...report.views.map((v) => v.measure.p95));
  console.log(`готово: ${report.views.length} кадров, худший p95 ${round1(worst)} мс, report-${TAG}.json`);
  if (report.errors.length > 0) console.log("ошибки консоли:", report.errors.join(" | "));
}

await main();
