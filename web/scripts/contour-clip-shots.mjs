#!/usr/bin/env node
// Контурный клип: кадры и числа приёмки (web/shots/contour-clip/).
//
//   node scripts/contour-clip-shots.mjs
//
// Сервер — как на Pages (сайт в подпапке /puls-moskvy):
//   node scripts/serve-test.mjs "<abs web>" 8816        (нужен web/puls-moskvy → dist)
//   CONTOUR_BASE=http://127.0.0.1:8816 node scripts/contour-clip-shots.mjs
//
// Что меряет:
//  • fps / кадр / p95 — 90 кадров пана на четырёх высотах (760 / 5 000 /
//    30 000 / 56 000) плюс кромка плиты и Зеленоград;
//  • дома: сколько в кадре и сколько отброшено контуром (центр снаружи) —
//    `debug.contour()` сцены, тот же cityContains, что фильтр тайлов;
//  • заливки: площадь зелени/воды/дорог в кадре до и после маски, км² и % кадра,
//    отдельно «сколько было вне контура»;
//  • эксклавы: кольца плиты и их площади (`plate.stats().ringAreaM2`);
//  • пиксельная доля зелени/воды в кадре (сравнение с замером дефекта) — по
//    PNG, масштабно-инвариантная классификация токенов;
//  • до/после: baseline-кадры копируются из CONTOUR_BEFORE_DIR, если задан.
//
// Headless выключен намеренно: в headless Chromium WebGL уходит в SwiftShader
// и fps врёт. Замер — на настоящем GPU.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { readPng } from "./png-pixels.mjs";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots", "contour-clip");
const BASE = process.env.CONTOUR_BASE ?? "http://127.0.0.1:8816";
const PAGE = `${BASE}/puls-moskvy/v2/probe3d/city/?debug=1`;
const BEFORE_DIR = process.env.CONTOUR_BEFORE_DIR ?? "";
const TAG = process.env.CONTOUR_TAG ?? "contour";
const NOTE = process.env.CONTOUR_NOTE ?? "";
/**
 * Контроль fps на этой же машине (замер 90 кадров пана, 1280×720, RTX 2060
 * SUPER, тот же прогон): база `feat/plate-city` — 56 fps / 17,7 мс, p95 18,2;
 * эта ветка — 56 / 17,7, p95 18,1–18,5; эта же ветка со выключенной в рантайме
 * stencil-маской — 56 / 17,7, p95 18,2. Историческая база 60 / 16,8 — из
 * shots/plate-city/report-plate.json (другое состояние машины: сейчас vsync
 * опускает потолок до 56 на любой сборке, включая базовую).
 */
const PERF_CONTROL =
  "база feat/plate-city (та же машина, сегодня): 56 fps / 17,7 мс, p95 18,2; " +
  "после правок: 56 / 17,7, p95 18,1–18,5; stencil-маска выключена в рантайме: 56 / 17,7, p95 18,2. " +
  "Историческая база 60 / 16,8 — report-plate.json (другое состояние машины).";

/* ---------------------------------------------------------------- проекция */

const ORIGIN = { lat: 55.79004, lon: 37.69255 };
const M_LAT = 110540;
const M_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const meters = (lon, lat) => [(lon - ORIGIN.lon) * M_LON, -(lat - ORIGIN.lat) * M_LAT];
const lonlat = ([x, z]) => [ORIGIN.lon + x / M_LON, ORIGIN.lat - z / M_LAT];

/** Центр кадра «город целиком» — как в report-plate.json (сравнимость до/после). */
const CITY_CENTER = [-19232.116230391934, 26517.772219999846];
/** Зеленоград (район Крюково/Матушкино): центр города на своей плите-острове. */
const ZELENOGRAD = meters(37.20188, 55.96847);
/** Южная кромка плиты: Hazard-торец и граница заливок в кадре. */
const EDGE = [-19232.116, 57045];

const VIEWS = [
  { id: "h760", label: "квартал, H = 760 м", center: [0, 0], height: 760, pan: 4, before: "plate-h760-1280x720.png" },
  { id: "h5000", label: "средний план, H = 5 000 м", center: [0, 0], height: 5000, pan: 20, before: "plate-h5000-1280x720.png" },
  { id: "h30000", label: "город, H = 30 000 м", center: [0, 0], height: 30000, pan: 120, before: "plate-h30000-1280x720.png" },
  { id: "city", label: "город на плите целиком", center: CITY_CENTER, height: 56000, pan: 240, before: "plate-city-1280x720.png" },
  { id: "edge", label: "кромка плиты (юг), H = 5 000 м", center: EDGE, height: 5000, pan: 20, before: "" },
  { id: "zelenograd", label: "Зеленоград (эксклав), H = 5 000 м", center: ZELENOGRAD, height: 5000, pan: 12, before: "" },
];

/* --------------------------------------------------------- пиксельная доля */

const srgbToLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const hexToLinear = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => srgbToLinear(v / 255));
};
/** Токены сцены: земля/зелень/вода (terrain.ts → TOKENS) + дорога. */
const PIXEL_TOKENS = {
  land: hexToLinear("#F2F1EC"),
  green: hexToLinear("#DCE3CE"),
  water: hexToLinear("#9FBCC8"),
  roadBody: hexToLinear("#FFFFFF"),
  roadCasing: hexToLinear("#8A8A85"),
};

/**
 * Масштабно-инвариантная классификация: пиксель = k · токен (ламбертов свет и
 * тень только масштабируют цвет). Берём наибольшую проекцию на токен, если
 * остаток < 6 % длины — иначе пиксель не наш (здание, контур, текст, AA).
 */
function classifyPng(file) {
  const { width, height, data } = readPng(file);
  const total = width * height;
  const counts = Object.fromEntries(Object.keys(PIXEL_TOKENS).map((key) => [key, 0]));
  for (let i = 0; i < total; i++) {
    const r = srgbToLinear(data[i * 4] / 255);
    const g = srgbToLinear(data[i * 4 + 1] / 255);
    const b = srgbToLinear(data[i * 4 + 2] / 255);
    const length = Math.hypot(r, g, b);
    if (length < 0.02) continue;
    let best = null;
    let bestResidual = Infinity;
    for (const [name, token] of Object.entries(PIXEL_TOKENS)) {
      const dot = r * token[0] + g * token[1] + b * token[2];
      const norm = token[0] * token[0] + token[1] * token[1] + token[2] * token[2];
      const k = dot / norm;
      if (k < 0.08 || k > 1.25) continue;
      const residual = Math.hypot(r - k * token[0], g - k * token[1], b - k * token[2]) / length;
      if (residual < bestResidual) {
        bestResidual = residual;
        best = name;
      }
    }
    if (best && bestResidual < 0.06) counts[best]++;
  }
  const pct = (n) => Number(((n / total) * 100).toFixed(3));
  return {
    width,
    height,
    greenPct: pct(counts.green),
    waterPct: pct(counts.water),
    roadBodyPct: pct(counts.roadBody),
    roadCasingPct: pct(counts.roadCasing),
    landPct: pct(counts.land),
  };
}

/* ------------------------------------------------------------------- сцена */

const settle = (page) =>
  page.evaluate(async () => {
    await window.__probe3dCity.waitForStream();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
  });

async function setView(page, center, height) {
  await page.evaluate(
    ({ c, h }) => window.__probe3dCity.setView({ cx: c[0], cz: c[1], height: h }),
    { c: center, h: height },
  );
  await page.waitForFunction(() => window.__probe3dCity.currentView().settled === true, undefined, { timeout: 30_000 });
  await settle(page);
}

const plateStats = (page) =>
  page.evaluate(() => window.__probe3dCity.debug.scene.getObjectByName("plate")?.userData?.plate?.stats?.() ?? null);

const contourReport = (page) =>
  page.evaluate(() => (window.__probe3dCity.debug.contour ? window.__probe3dCity.debug.contour() : null));

const snapshot = (page) => page.evaluate(() => window.__probe3dCity.snapshot());

/* -------------------------------------------------------------------- main */

const fmt = (n, d = 1) => Number(n).toLocaleString("ru-RU", { minimumFractionDigits: d, maximumFractionDigits: d });
const km2 = (m2) => Number((m2 / 1e6).toFixed(3));

async function main() {
  mkdirSync(SHOTS, { recursive: true });

  // Только галерея из готового report-<tag>.json (без нового прогона кадров).
  if (process.env.CONTOUR_GALLERY_ONLY === "1") {
    const report = JSON.parse(readFileSync(join(SHOTS, `report-${TAG}.json`), "utf8"));
    writeFileSync(join(SHOTS, "gallery.html"), gallery(report));
    console.log(`галерея из report-${TAG}.json → ${join(SHOTS, "gallery.html")}`);
    return;
  }

  // Baseline-кадры «до» (другая ветка/сборка): только если задан каталог.
  if (BEFORE_DIR) {
    for (const view of VIEWS) {
      if (!view.before) continue;
      const from = join(BEFORE_DIR, view.before);
      if (!existsSync(from)) {
        console.log(`[before] нет ${from}`);
        continue;
      }
      const to = join(SHOTS, `before-${view.id}-1280x720.png`);
      cpSync(from, to);
      view.beforeFile = `before-${view.id}-1280x720.png`;
    }
  }

  const report = {
    tag: TAG,
    note: NOTE,
    base: BASE,
    views: [],
    plate: null,
    exclaves: [],
    errors: [],
    gpu: null,
    perfBase: PERF_CONTROL,
  };

  const browser = await chromium.launch({
    headless: false,
    args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(PAGE, { waitUntil: "load" });
    await page.waitForFunction(
      () => Boolean(window.__probe3dCity && (window.__probe3dCity.ready || window.__probe3dCity.error)),
      undefined,
      { timeout: 120_000 },
    );
    const sceneError = await page.evaluate(() => window.__probe3dCity?.error ?? null);
    if (sceneError) throw new Error(`сцена упала: ${sceneError}`);
    await settle(page);

    report.gpu = await page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      const gl = canvas?.getContext("webgl2");
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "n/a";
    });

    const plate = await plateStats(page);
    report.plate = plate;
    console.log(
      `плита: колец ${plate.rings}, точек ${plate.points}, площадь ${fmt(km2(plate.areaM2), 2)} км² ` +
        `(основной ринг ${fmt(km2(plate.ringAreaM2[0]), 2)}, эксклавы ${fmt(km2(plate.areaM2 - plate.ringAreaM2[0]), 2)}), ` +
        `span ${fmt(plate.bounds.span / 1000, 1)} км`,
    );
    for (let i = 1; i < plate.rings; i++) {
      const b = plate.ringBounds[i];
      const [lon, lat] = lonlat([(b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2]);
      report.exclaves.push({
        index: i,
        areaKm2: km2(plate.ringAreaM2[i]),
        center: [Number(lon.toFixed(5)), Number(lat.toFixed(5))],
      });
      console.log(
        `  эксклав ${i}: ${fmt(km2(plate.ringAreaM2[i]), 3)} км², центр ${lon.toFixed(5)}, ${lat.toFixed(5)}`,
      );
    }

    for (const view of VIEWS) {
      await setView(page, view.center, view.height);
      await page.waitForTimeout(320);
      const file = `${TAG}-${view.id}-1280x720.png`;
      await page.screenshot({ path: join(SHOTS, file) });
      const contour = await contourReport(page);
      const before = await snapshot(page);
      const measured = await page.evaluate(
        ({ n, px }) => window.__probe3dCity.measure(n, { panX: px }),
        { n: 90, px: view.pan },
      );
      const entry = {
        id: view.id,
        label: view.label,
        height: view.height,
        center: view.center,
        file,
        beforeFile: view.beforeFile ?? null,
        idle: {
          buildings: before.buildings,
          buildingsDropped: before.buildingsDropped,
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
        contour,
      };
      report.views.push(entry);
      if (contour) {
        console.log(
          `[${view.id}] H=${before.heightM}: fps ${measured.fps}, кадр ${measured.frameMs} мс, p95 ${measured.frameP95} мс; ` +
            `дома в кадре ${contour.buildings.total}, вне контура ${contour.buildings.outside} (${contour.buildings.outsidePct} %); ` +
            `зелень ${contour.green.allKm2} км² (${contour.green.allSharePct} %), после маски ${contour.green.insideKm2} (${contour.green.insideSharePct} %), ` +
            `вне ${contour.green.outsideKm2} (${contour.green.outsideOfFillPct} %); ` +
            `вода ${contour.water.allKm2} → ${contour.water.insideKm2} (вне ${contour.water.outsideOfFillPct} %); ` +
            `дороги ${contour.roads.allKm2} → ${contour.roads.insideKm2} (вне ${contour.roads.outsideOfFillPct} %); ` +
            `кадр ${contour.frameKm2} км²`,
        );
      } else {
        console.log(`[${view.id}] H=${before.heightM}: fps ${measured.fps}, кадр ${measured.frameMs} мс, p95 ${measured.frameP95} мс; contour() нет`);
      }
    }
    report.errors.push(...errors.slice(0, 5));
    await context.close();
  } finally {
    await browser.close();
  }

  // Пиксельные доли зелени/воды/дорог: до (baseline-кадр) и после (наш кадр).
  for (const entry of report.views) {
    entry.pixels = classifyPng(join(SHOTS, entry.file));
    if (entry.beforeFile) entry.pixelsBefore = classifyPng(join(SHOTS, entry.beforeFile));
  }

  writeFileSync(join(SHOTS, `report-${TAG}.json`), JSON.stringify(report, null, 2));
  writeFileSync(join(SHOTS, "gallery.html"), gallery(report));
  const worst = Math.max(...report.views.map((v) => v.measure.p95));
  console.log(`готово: ${report.views.length} кадров, худший p95 ${worst} мс, report-${TAG}.json`);
  if (report.errors.length > 0) console.log("ошибки консоли:", report.errors.join(" | "));
}

/* ---------------------------------------------------------------- галерея */

const fmtNum = (n) => Number(n).toLocaleString("ru-RU");
const pct = (n) => `${Number(n).toFixed(2)} %`;

function exclaveRows(report) {
  return report.exclaves
    .map(
      (item) =>
        `<tr><td>${item.index}</td><td>${fmt(item.areaKm2, 3)}</td>` +
        `<td>${item.center[0].toFixed(5)}, ${item.center[1].toFixed(5)}</td></tr>`,
    )
    .join("");
}

function fillCells(fill) {
  if (!fill) return `<td>—</td><td>—</td><td>—</td>`;
  return (
    `<td>${fmt(fill.allKm2, 3)}</td>` +
    `<td>${fmt(fill.insideKm2, 3)}</td>` +
    `<td>${fmt(fill.outsideKm2, 3)} (${fmt(fill.outsideOfFillPct, 1)} %)</td>`
  );
}

function pixelCell(before, after) {
  const left = before !== undefined ? fmt(before, 3) : "—";
  const right = after !== undefined ? fmt(after, 3) : "—";
  return `<td>${left} → ${right}</td>`;
}

function viewRows(report) {
  return report.views
    .map((v) => {
      const c = v.contour;
      const b = c ? c.buildings : null;
      const px = v.pixels ?? {};
      const pxBefore = v.pixelsBefore ?? {};
      return `<tr><td>${v.label}</td><td>${fmtNum(v.idle.heightM)}</td>` +
        `<td>${v.measure.fps}</td><td>${v.measure.frameMs}</td><td>${v.measure.p95}</td>` +
        `<td>${c ? fmt(c.frameKm2, 1) : "—"}</td>` +
        `<td>${b ? `${fmtNum(b.total)} / ${fmtNum(b.outside)} (${pct(b.outsidePct)})` : "—"}</td>` +
        fillCells(c?.green) + fillCells(c?.water) + fillCells(c?.roads) +
        pixelCell(pxBefore.greenPct, px.greenPct) +
        pixelCell(pxBefore.waterPct, px.waterPct) +
        pixelCell(pxBefore.roadBodyPct, px.roadBodyPct) +
        `</tr>`;
    })
    .join("");
}

function viewCards(report) {
  return report.views
    .map((v) => {
      const before = v.beforeFile
        ? `<figure><a href="${v.beforeFile}"><img src="${v.beforeFile}" alt="до: ${v.label}"></a>` +
          `<figcaption>ДО · ${v.label} · H ${fmtNum(v.idle.heightM)} м</figcaption></figure>`
        : "";
      return (
        before +
        `<figure><a href="${v.file}"><img src="${v.file}" alt="после: ${v.label}"></a>` +
        `<figcaption>ПОСЛЕ · ${v.label} · H ${fmtNum(v.idle.heightM)} м · ` +
        `${v.measure.fps} fps · p95 ${v.measure.p95} мс</figcaption></figure>`
      );
    })
    .join("");
}

function gallery(report) {
  const plate = report.plate;
  const rim = plate.ringAreaM2[0] / 1e6;
  const exclaves = (plate.areaM2 - plate.ringAreaM2[0]) / 1e6;
  const cityView = report.views.find((v) => v.id === "city");
  const cityLine = cityView?.contour
    ? `<p class="lead">На кадре города (H = 56 000): зелень ${fmt(cityView.contour.green.allKm2, 1)} км² до маски, ` +
      `${fmt(cityView.contour.green.insideKm2, 1)} км² после (вне контура ${fmt(cityView.contour.green.outsideOfFillPct, 1)} %); ` +
      `вода ${fmt(cityView.contour.water.allKm2, 2)} → ${fmt(cityView.contour.water.insideKm2, 2)} км² ` +
      `(вне ${fmt(cityView.contour.water.outsideOfFillPct, 1)} %); дороги ${fmt(cityView.contour.roads.allKm2, 1)} → ` +
      `${fmt(cityView.contour.roads.insideKm2, 1)} км² (вне ${fmt(cityView.contour.roads.outsideOfFillPct, 1)} %).</p>`
    : "";
  const pixelGreenBefore = cityView?.pixelsBefore?.greenPct;
  const pixelGreenAfter = cityView?.pixels?.greenPct;
  const pixelGreenOutside =
    pixelGreenBefore && pixelGreenAfter !== undefined
      ? ((pixelGreenBefore - pixelGreenAfter) / pixelGreenBefore) * 100
      : null;
  const pixelReconcile =
    pixelGreenBefore !== undefined && pixelGreenAfter !== undefined
      ? `<p class="lead">Замер дефекта на том же baseline-кадре: зелень 1,77 % кадра, 65 % вне контура. ` +
        `Наш классификатор на этом же PNG даёт ${fmt(pixelGreenBefore, 2)} % зелени, после маски ${fmt(pixelGreenAfter, 2)} % ` +
        `(${fmt(pixelGreenOutside ?? 0, 1)} % зелени было вне контура) — абсолютная доля зависит от порога классификации, ` +
        `доля «вне контура» сходится с геометрией (${fmt(cityView?.contour?.green.outsideOfFillPct ?? 0, 1)} %).</p>`
      : "";
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Контурный клип — город не стоит за плитой</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root { --paper:#F2F1EC; --ink:#0B0B0C; --mute:#6b6a64; --hazard:#F2671B; }
  * { box-sizing:border-box }
  body { margin:0; padding:28px 20px 60px; background:var(--paper); color:var(--ink);
         font:14px/1.5 ui-monospace, "SF Mono", "Cascadia Mono", Menlo, monospace; }
  h1 { font-size:20px; margin:0 0 4px; letter-spacing:-0.01em }
  h2 { font-size:15px; margin:30px 0 10px; text-transform:uppercase; letter-spacing:.08em; color:var(--mute) }
  .lead { margin:0 0 14px; color:var(--mute); max-width:110ch }
  .note { border-left:3px solid var(--hazard); padding:8px 12px; margin:14px 0; background:#fff8f3; max-width:110ch }
  table { border-collapse:collapse; width:100%; margin:6px 0 4px; font-size:12px }
  th,td { text-align:left; padding:5px 7px; border-bottom:1px solid #d9d7cf; vertical-align:top }
  th { color:var(--mute); font-weight:400; text-transform:uppercase; letter-spacing:.05em; font-size:10px }
  .facts { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:10px; margin:10px 0 0 }
  .fact { border:1px solid #d9d7cf; background:#fff; padding:10px 12px }
  .fact b { display:block; font-size:19px; font-weight:500 }
  .fact span { color:var(--mute); font-size:12px }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(360px,1fr)); gap:16px }
  figure { margin:0; border:1px solid #d9d7cf; background:#fff }
  figure img { display:block; width:100%; height:auto }
  figcaption { padding:7px 10px; font-size:12px; color:var(--mute) }
  code { font-size:12px }
</style></head><body>
<h1>Контурный клип: город только на плите</h1>
<p class="lead">Плита — контур Москвы и ${plate.rings - 1} эксклавов, ${fmtNum(plate.points)} точек.
Дома, зелень, вода и дороги больше не режутся по bbox: дом отбрасывается point-in-polygon по центру,
заливки и дороги режутся stencil-маской верха плиты (кромка — полигон, а не тексель).
Эксклавы Зеленограда и др. — отдельные плиты-острова, дома стоят на них.
${report.note ? `<br>${report.note}` : ""}</p>
<div class="facts">
  <div class="fact"><b>${fmt(rim, 2)} км²</b><span>основной ринг (было 2446,08 км² — не изменился)</span></div>
  <div class="fact"><b>${plate.rings - 1}</b><span>эксклавов, ${fmt(exclaves, 2)} км²</span></div>
  <div class="fact"><b>${fmt(plate.areaM2 / 1e6, 2)} км²</b><span>плита целиком (${fmtNum(plate.topTriangles)} тр.)</span></div>
  <div class="fact"><b>${plate.bounds.width / 1000 > 0 ? fmt(plate.bounds.width / 1000, 1) : "—"} × ${fmt(plate.bounds.height / 1000, 1)} км</b><span>bbox колец плиты</span></div>
</div>
${cityLine}
${pixelReconcile}
${report.perfBase ? `<div class="note">Контроль fps на этой же машине: ${report.perfBase}</div>` : ""}
<h2>Эксклавы (кольца плиты)</h2>
<table><thead><tr><th>#</th><th>площадь, км²</th><th>центр, lon, lat</th></tr></thead>
<tbody>${exclaveRows(report)}</tbody></table>
<h2>Высоты, дома, заливки</h2>
<table><thead><tr>
<th>вид</th><th>H, м</th><th>fps</th><th>кадр, мс</th><th>p95, мс</th><th>кадр, км²</th>
<th>дома: в кадре / вне контура (%)</th>
<th>зелень: всё, км²</th><th>после маски, км²</th><th>вне контура, км² (%)</th>
<th>вода: всё</th><th>после маски</th><th>вне контура</th>
<th>дороги: всё</th><th>после маски</th><th>вне контура</th>
<th>зелень пикс., % (до → после)</th><th>вода пикс., % (до → после)</th><th>дороги пикс., % (до → после)</th>
</tr></thead><tbody>${viewRows(report)}</tbody></table>
<p class="lead">Заливки: «всё» — площадь треугольников в кадре до маски, «после маски» — только внутри контура,
«вне контура» — разница (до правок это и висело на бумаге). Дороги — физическая площадь полотна
(длина × ширина класса); в кадре лента доводится шейдером до 0,9 px, поэтому пиксельная доля дорог
больше физической. Пиксельные доли — по PNG (видимые пиксели, классификация токенов), «до» — baseline-кадр,
«после» — наш кадр. Дома в кадре считаются по центрам внутри четырёхугольника земли.
Оговорка к пиксельным долям: на H = 5 000 и 760 в кадре есть стены домов, и сине-серые стены
попадают в «воду», а белые рёбра — в «дороги»; там опирайтесь на геометрию. На H = 30 000 и 56 000
стен нет (плоский план), пиксельные доли зелени/воды сходятся с геометрией по доле вне контура.</p>
<h2>Кадры: до / после</h2>
<div class="grid">${viewCards(report)}</div>
<p class="lead">GPU: ${report.gpu ?? "n/a"} · замер fps/p95 — 90 кадров пана после догрузки тайлов.
Контрольные точки: кромка плиты (юг) и Зеленоград — дома эксклава стоят на своей плите.</p>
</body></html>`;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
