#!/usr/bin/env node
// Кадры деревьев 3D-сцены (web/shots/trees/) и числа для отчёта.
//
//   TREES_BASE=http://127.0.0.1:8817 TREES_TAG=trees node scripts/trees-shots.mjs
//   TREES_BASE=http://127.0.0.1:8816 TREES_TAG=base  TREES_OUT=trees-base node scripts/trees-shots.mjs
//   node scripts/trees-shots.mjs --diff
//
// Сервер поднимается отдельно (страница статического экспорта):
//   node scripts/serve-test.mjs "<abs web>" 8817
//
// Что меряет на каждом кадре (desktop 1280×720 DPR1 и phone 390×844 DPR2):
//   · деревья в кадре, их треугольники и сегменты обводки — из snapshot();
//   · fps / p95 / кадр / render и draw calls — measure(90) с паном;
//   · пиксели: доля кроны и кислоты в кадре, контраст кроны к грунту и к дому
//     (WCAG по средним цветам классов), толщина чернильной обводки в px;
//   · --diff: сколько пикселей кадра изменилось против базовой сборки
//     (feat/plate-city) — дефолтный кадр и кадр с фиксированным светом.
//
// Свет: страница пробы `/v2/probe3d/city/` живёт на константном SUN_DIR (часы
// не участвуют), а для «фиксированного ?t=» кадр дополнительно снимается с
// `setTimeOfDay(720)` — это ровно тот же свет, что `?t=12:00` в продукте.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import sharp from "sharp";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const TAG = process.env.TREES_TAG ?? "trees";
const BASE = process.env.TREES_BASE ?? "http://127.0.0.1:8817";
const OUT = join(WEB_ROOT, "shots", process.env.TREES_OUT ?? "trees");
/**
 * Кадр без HUD: отладочная плашка `?debug=1` — DOM, она попадает в скриншот и
 * шумит диф (fps/кадр в тексте меняются от прогона к прогону). Ручка
 * `window.__probe3dCity.debug` (сцена/камера) отдаётся и без флага.
 */
const PAGE = `${BASE}/puls-moskvy/v2/probe3d/city/`;
const READY = () => Boolean(window.__probe3dCity && (window.__probe3dCity.ready === true || window.__probe3dCity.error));

/**
 * Высоты кадра, м. 30 000 и 56 000 — город целиком (там крон нет по смыслу).
 * H = 760 стоит в ЦЕНТРЕ ПРОДУКТОВОГО КАДРА (cx 325, cz 240 — `session.ts`,
 * `?scene=3d`): это и есть утверждённый дефолтный вид владельца, по нему же
 * считается диф «сколько пикселей кадра изменилось».
 */
const VIEWS = [
  { id: "h760", height: 760, center: [325, 240], pan: 4 },
  { id: "h5000", height: 5000, center: [0, 0], pan: 20 },
  { id: "h30000", height: 30000, center: [0, 0], pan: 120 },
  { id: "h56000", height: 56000, center: "plate", pan: 240 },
  { id: "park", height: 760, center: [-1400, -1300], pan: 3 },
];

const VIEWPORTS = [
  { id: "desktop", width: 1280, height: 720, dpr: 1, touch: false },
  { id: "phone", width: 390, height: 844, dpr: 2, touch: true },
];

/** Токены палитры: по ним классифицируются пиксели кадра. */
const CROWN = [0xbe, 0xcf, 0x96];
const ACCENT = [0xc9, 0xdd, 0x41];
const GREEN = [0xdc, 0xe3, 0xce];
const LAND = [0xf2, 0xf1, 0xec];
/** Семейства домов из geometry.ts (стены): по ним меряем контраст к дому. */
const HOUSE = {
  cream: [0xed, 0xea, 0xe4],
  gray: [0x8a, 0x8a, 0x85],
  orange: [0xe2, 0x67, 0x1b],
  red: [0xc0, 0x39, 0x2b],
  blue: [0x2d, 0x5f, 0x8a],
};

const fmt = (n) => Number(n).toLocaleString("ru-RU");
const r1 = (n) => Math.round(n * 10) / 10;

const waitScene = (page) =>
  page.waitForFunction(READY, undefined, { timeout: 180_000 }).then(async () => {
    const error = await page.evaluate(() => window.__probe3dCity?.error ?? null);
    if (error) throw new Error(`сцена упала: ${error}`);
  });

const settle = (page) =>
  page.evaluate(async () => {
    await window.__probe3dCity.waitForStream();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
  });

const setView = async (page, center, height) => {
  await page.evaluate(
    ({ c, h }) => window.__probe3dCity.setView({ cx: c[0], cz: c[1], height: h }),
    { c: center, h: height },
  );
  await page.waitForFunction(() => window.__probe3dCity.currentView().settled === true, undefined, {
    timeout: 60_000,
  });
  await settle(page);
};

/**
 * Экранная геометрия одного дерева: проекция центра диска через камеру сцены
 * (в CSS px) и экранный радиус. Ищем дерево ближе к центру кадра, у которого
 * диск не меньше 6 px — по нему меряем пиксели обводки.
 *
 * Здесь же считается, сколько деревьев РЕАЛЬНО в кадре: слой держит деревья всех
 * загруженных тайлов (включая запас на пан), а «на кадр» — это те, чей центр
 * проецируется внутрь канваса.
 */
const treeSample = (page) =>
  page.evaluate(() => {
    const handle = window.__probe3dCity;
    const mesh = handle.debug.scene.getObjectByName("trees-fill");
    if (!mesh || mesh.count === 0) return null;
    const camera = handle.debug.camera;
    camera.updateMatrixWorld(true);
    const view = camera.matrixWorldInverse.elements;
    const proj = camera.projectionMatrix.elements;
    const mul = (m, v) => {
      const [x, y, z, w] = v;
      return [
        m[0] * x + m[4] * y + m[8] * z + m[12] * w,
        m[1] * x + m[5] * y + m[9] * z + m[13] * w,
        m[2] * x + m[6] * y + m[10] * z + m[14] * w,
        m[3] * x + m[7] * y + m[11] * z + m[15] * w,
      ];
    };
    const project = (x, y, z) => {
      const eye = mul(view, [x, y, z, 1]);
      const clip = mul(proj, eye);
      const ndcX = clip[0] / clip[3];
      const ndcY = clip[1] / clip[3];
      return [(ndcX * 0.5 + 0.5) * window.innerWidth, (-ndcY * 0.5 + 0.5) * window.innerHeight];
    };
    // Инстанс = 16 чисел матрицы: перенос в 12..14, радиус = длина оси X.
    const m = mesh.instanceMatrix.array;
    const rect = handle.debug.renderer.domElement.getBoundingClientRect();
    const pxPerM = window.innerHeight / (camera.top - camera.bottom);
    let inFrame = 0;
    let best = null;
    for (let i = 0; i < mesh.count; i++) {
      const o = i * 16;
      const x = m[o + 12];
      const z = m[o + 14];
      const radius = Math.hypot(m[o], m[o + 1], m[o + 2]);
      // Центр борта диска: ножка 0,5 радиуса + половина толщины 0,15 (trees.ts).
      const discY = m[o + 13] + (0.5 + 0.075) * radius;
      const [sx, sy] = project(x, discY, z);
      const px = sx - rect.left;
      const py = sy - rect.top;
      const visible = px >= 0 && py >= 0 && px <= rect.width && py <= rect.height;
      if (visible) inFrame += 1;
      if (!visible) continue;
      if (px < 8 || py < 8 || px > rect.width - 8 || py > rect.height - 8) continue;
      const rpx = radius * pxPerM;
      if (rpx < 6) continue;
      const d = Math.hypot(px - rect.width / 2, py - rect.height / 2);
      if (!best || d < best.distance) {
        best = { x: px, y: py, radiusPx: rpx, distance: d, worldX: x, worldZ: z, radiusM: radius };
      }
    }
    const common = { inFrame, layerCount: mesh.count, width: rect.width, height: rect.height };
    if (!best) return common;
    return {
      ...common,
      cssX: +best.x.toFixed(2),
      cssY: +best.y.toFixed(2),
      radiusPx: +best.radiusPx.toFixed(2),
      worldX: Math.round(best.worldX),
      worldZ: Math.round(best.worldZ),
      radiusM: +best.radiusM.toFixed(2),
    };
  });

function srgb(v) {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}
function luminance([r, g, b]) {
  const lin = (c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}
const near = (px, target, tol) =>
  Math.abs(px[0] - target[0]) <= tol &&
  Math.abs(px[1] - target[1]) <= tol &&
  Math.abs(px[2] - target[2]) <= tol;

/**
 * Пиксельная статистика кадра: доли кроны/кислоты/обводки, средние цвета
 * классов (крона, зелень, земля, семейства домов) и контрасты по ним.
 * Классы — «попал в ±tol от токена», поэтому это измерение, а не догадка.
 */
async function framePixels(file) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const total = info.width * info.height;
  const sums = new Map();
  const counts = new Map();
  let ink = 0;
  const add = (name, px) => {
    const prev = sums.get(name) ?? [0, 0, 0];
    prev[0] += px[0];
    prev[1] += px[1];
    prev[2] += px[2];
    sums.set(name, prev);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  for (let i = 0; i < total; i++) {
    const px = [data[i * 3], data[i * 3 + 1], data[i * 3 + 2]];
    if (px[0] + px[1] + px[2] < 150) {
      ink++;
      continue;
    }
    if (near(px, ACCENT, 20)) add("accent", px);
    else if (near(px, CROWN, 18)) add("crown", px);
    else if (near(px, GREEN, 10)) add("green", px);
    else if (near(px, LAND, 10)) add("land", px);
    for (const [name, token] of Object.entries(HOUSE)) {
      if (near(px, token, 26)) add(`house-${name}`, px);
    }
  }
  const mean = (name) => {
    const sum = sums.get(name);
    if (!sum) return null;
    const count = counts.get(name);
    return {
      rgb: [Math.round(sum[0] / count), Math.round(sum[1] / count), Math.round(sum[2] / count)],
      share: +((count / total) * 100).toFixed(3),
    };
  };
  const crown = mean("crown");
  const out = {
    width: info.width,
    height: info.height,
    pixels: total,
    crownPercent: crown ? crown.share : 0,
    accentPercent: mean("accent") ? mean("accent").share : 0,
    inkPercent: +((ink / total) * 100).toFixed(3),
    greenPercent: mean("green") ? mean("green").share : 0,
    landPercent: mean("land") ? mean("land").share : 0,
    colors: { crown: crown ? crown.rgb : null, accent: mean("accent")?.rgb ?? null, green: mean("green")?.rgb ?? null },
    contrast: {},
  };
  if (crown) {
    const green = mean("green");
    const land = mean("land");
    if (green) out.contrast.ground = contrast(crown.rgb, green.rgb);
    if (land) out.contrast.land = contrast(crown.rgb, land.rgb);
    for (const name of Object.keys(HOUSE)) {
      const family = mean(`house-${name}`);
      if (family && family.share >= 0.2) out.contrast[`house-${name}`] = contrast(crown.rgb, family.rgb);
    }
  }
  return out;
}

/**
 * Толщина чернильной обводки у диска: горизонтальный срез через центр диска,
 * ищем крону и меряем чернильный прогон сразу за её краем (слева и справа).
 *
 * Обводка антиалиасится, поэтому «сырых» пикселей меньше, чем толщина: считаем
 * ПОКРЫТИЕ — сумму (фон − пиксель)/(фон − чернила) по прогону, это и есть
 * эффективная толщина в пикселях (1 CSS px = 2 устройства на DPR2).
 */
async function inkThickness(file, sample, dpr) {
  if (!sample) return null;
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const cx = Math.round(sample.cssX * dpr);
  const cy = Math.round(sample.cssY * dpr);
  const half = Math.ceil(sample.radiusPx * dpr * 1.8);
  if (cy < 0 || cy >= info.height || cx < 0 || cx >= info.width) return null;
  const at = (x) => [
    data[(cy * info.width + x) * 3],
    data[(cy * info.width + x) * 3 + 1],
    data[(cy * info.width + x) * 3 + 2],
  ];
  const luma = (p) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
  const isCrown = (p) => near(p, CROWN, 22) || near(p, ACCENT, 24);
  const INK_LUMA = 26;
  const edges = [];
  for (const dir of [-1, 1]) {
    let sawCrown = false;
    let darkSum = 0;
    let darkPx = 0;
    let gap = 0;
    let bg = 230;
    for (let k = 1; k <= half; k++) {
      const x = cx + dir * k;
      if (x < 0 || x >= info.width) break;
      const p = at(x);
      if (isCrown(p)) {
        sawCrown = true;
        gap = 0;
        continue;
      }
      if (!sawCrown) continue;
      const l = luma(p);
      if (l < 150) {
        // Фон — то, что лежало до обводки: крона или трава.
        darkSum += Math.min(1, Math.max(0, (bg - l) / (bg - INK_LUMA)));
        darkPx += 1;
        gap = 0;
        continue;
      }
      if (++gap >= 2) break;
      bg = l;
    }
    if (sawCrown) edges.push({ coverage: +darkSum.toFixed(2), darkPx });
  }
  if (edges.length === 0) return null;
  const coverage = edges.reduce((sum, edge) => sum + edge.coverage, 0) / edges.length;
  return {
    devicePx: Math.round(coverage * 100) / 100,
    cssPx: Math.round((coverage / dpr) * 100) / 100,
    edges,
    scanY: cy,
    scanX: cx,
  };
}

async function gpuName(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const gl = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "n/a";
  });
}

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
  await waitScene(page);
  await settle(page);
  report.gpu = await gpuName(page);

  const plateStats = await page.evaluate(
    () => window.__probe3dCity.debug.scene.getObjectByName("plate")?.userData?.plate?.stats() ?? null,
  );
  const plateCenter =
    plateStats && plateStats.bounds
      ? [(plateStats.bounds.minX + plateStats.bounds.maxX) / 2, (plateStats.bounds.minZ + plateStats.bounds.maxZ) / 2]
      : [0, 0];

  // Дефолтный кадр: без вызова setView, ровно то, что открывается по ссылке.
  const defaultFile = `${TAG}-default-${viewport.width}x${viewport.height}.png`;
  await page.screenshot({ path: join(OUT, defaultFile) });
  // Тот же дефолтный вид, но свет зафиксирован (== ?t=12:00 в продукте).
  await page.evaluate(() => window.__probe3dCity.setTimeOfDay(12 * 60));
  await page.waitForTimeout(260);
  const fixedFile = `${TAG}-default-t1200-${viewport.width}x${viewport.height}.png`;
  await page.screenshot({ path: join(OUT, fixedFile) });
  await page.evaluate(() => window.__probe3dCity.setTimeOfDay(null));
  await page.waitForTimeout(120);

  for (const view of VIEWS) {
    const center = view.center === "plate" ? plateCenter : view.center;
    await setView(page, center, view.height);
    await page.waitForTimeout(320);
    const file = `${TAG}-${view.id}-${viewport.width}x${viewport.height}.png`;
    await page.screenshot({ path: join(OUT, file) });
    const idle = await page.evaluate(() => window.__probe3dCity.snapshot());
    const sample = await treeSample(page);
    const measured = await page.evaluate(
      ({ n, px }) => window.__probe3dCity.measure(n, { panX: px }),
      { n: 90, px: view.pan },
    );
    const pixels = await framePixels(join(OUT, file));
    const ink = await inkThickness(join(OUT, file), sample, viewport.dpr);
    const entry = {
      viewport: viewport.id,
      view: view.id,
      height: idle.heightM,
      file,
      frame: {
        trees: sample?.inFrame ?? 0,
        triangles: (sample?.inFrame ?? 0) * 60,
      },
      idle: {
        trees: idle.trees ?? 0,
        treeTriangles: idle.treeTriangles ?? 0,
        treeSegments: idle.treeSegments ?? 0,
        triangles: idle.triangles,
        calls: idle.calls,
        buildings: idle.buildings,
        tiles: idle.tiles,
        greenPolys: idle.greenPolys,
        heightM: idle.heightM,
      },
      measure: {
        fps: measured.fps,
        frameMs: measured.frameMs,
        p95: measured.frameP95,
        renderMs: measured.renderMs,
        renderP95: measured.renderP95,
        triangles: measured.triangles,
        calls: measured.calls,
        trees: measured.trees ?? 0,
        treeTriangles: measured.treeTriangles ?? 0,
        treeSegments: measured.treeSegments ?? 0,
      },
      pixels,
      sample,
      ink,
    };
    report.views.push(entry);
    console.log(
      `[${viewport.id}] ${view.id} H=${idle.heightM}: в кадре ${sample?.inFrame ?? 0} деревьев ` +
        `(${fmt((sample?.inFrame ?? 0) * 60)} тр.), в слое ${idle.trees ?? 0}, fps ${measured.fps}, ` +
        `кадр ${measured.frameMs} мс, p95 ${measured.frameP95} мс, render ${measured.renderMs} мс, ` +
        `draw ${measured.calls}, ` +
        `крона ${pixels.crownPercent} % кадра, кислота ${pixels.accentPercent} %, ink ${pixels.inkPercent} %` +
        (ink ? `, обводка ${ink.devicePx} px (${ink.cssPx} CSS)` : ""),
    );
  }
  report.errors.push(...errors.slice(0, 6));
  await context.close();
}

/* --------------------------------------------------------------- галерея */

function gallery(reports, options = {}) {
  const hero = options.hero ?? null;
  const card = (view, imageBase = "") =>
    `<figure><a href="${imageBase}${view.file}"><img src="${imageBase}${view.file}" alt="${view.view}"></a>` +
    `<figcaption>${view.viewport} · H ${fmt(view.idle.heightM)} м · деревьев в кадре ${fmt(view.frame.trees)} · ` +
    `${fmt(view.frame.triangles)} тр. · ${view.measure.fps} fps · p95 ${view.measure.p95} мс` +
    (view.ink ? ` · обводка ${view.ink.devicePx} px` : "") +
    `</figcaption></figure>`;
  const row = (view) =>
    `<tr><td>${view.viewport}</td><td>${view.view}</td><td>${fmt(view.idle.heightM)}</td>` +
    `<td>${fmt(view.frame.trees)}</td><td>${fmt(view.frame.triangles)}</td>` +
    `<td>${fmt(view.idle.trees)}</td><td>${fmt(view.idle.treeTriangles)}</td>` +
    `<td>${view.measure.triangles ? fmt(view.measure.triangles) : "—"}</td>` +
    `<td>${view.measure.fps}</td><td>${view.measure.p95}</td><td>${view.measure.renderMs}</td>` +
    `<td>${view.measure.calls}</td><td>${view.pixels.crownPercent}</td>` +
    `<td>${view.pixels.accentPercent}</td><td>${view.ink ? view.ink.devicePx : "—"}</td></tr>`;
  const sections = reports
    .map((report) => {
      // Кадры базовой сборки лежат рядом, в shots/trees-base/: путь от галереи.
      const imageBase = report.tag === "trees" ? "" : "../trees-base/";
      return `<section>
<h2>${report.tag}</h2>
<table><thead><tr><th>экран</th><th>вид</th><th>H, м</th><th>деревьев в кадре</th><th>тр. в кадре</th>
<th>в слое</th><th>тр. в слое</th><th>все тр.</th><th>fps</th><th>p95, мс</th>
<th>render, мс</th><th>draw</th><th>крона, % кадра</th><th>кислота, %</th><th>обводка, px</th></tr></thead>
<tbody>${report.views.map(row).join("")}</tbody></table>
<p class="lead">GPU: ${report.gpu ?? "n/a"} · замер 90 кадров пана после догрузки тайлов.</p>
<div class="grid">${report.views.map((view) => card(view, imageBase)).join("")}</div>
</section>`;
    })
    .join("");

  // «Было / стало»: базовая сборка (feat/plate-city) и эта, один вид и один свет.
  const treesReport = reports.find((report) => report.tag === "trees") ?? reports[0];
  const baseReport = reports.find((report) => report !== treesReport);
  const pick = (report, id, viewport) =>
    report?.views.find((view) => view.view === id && view.viewport === viewport);
  const compare = [
    ["h760", "desktop"],
    ["park", "desktop"],
  ]
    .map(([id, viewport]) => {
      const before = pick(baseReport, id, viewport);
      const after = pick(treesReport, id, viewport);
      if (!before || !after) return "";
      return `<div class="pair">
  <figure><a href="../trees-base/${before.file}"><img src="../trees-base/${before.file}" alt="база"></a>
  <figcaption>база · ${after.view} · ${before.measure.fps} fps · p95 ${before.measure.p95} мс</figcaption></figure>
  <figure><a href="${after.file}"><img src="${after.file}" alt="деревья"></a>
  <figcaption>деревья · ${fmt(after.frame.trees)} в кадре · ${after.measure.fps} fps · p95 ${after.measure.p95} мс</figcaption></figure>
</div>`;
    })
    .join("");

  /**
   * Витрина — парк (Сокольники): там крон много и видно язык целиком. Факты и
   * крупный план берём с ОДНОГО вида, чтобы числа и картинка не разъезжались.
   */
  const featured =
    treesReport.views.find((view) => view.view === "park" && view.viewport === "desktop") ??
    treesReport.views.find((view) => view.ink) ??
    treesReport.views[0];
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Деревья в 3D-сцене</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root { --paper:#F2F1EC; --ink:#0B0B0C; --mute:#6b6a64; --green:#BECF96; }
  * { box-sizing:border-box }
  body { margin:0; padding:28px 20px 60px; background:var(--paper); color:var(--ink);
         font:14px/1.5 ui-monospace, "SF Mono", "Cascadia Mono", Menlo, monospace; }
  h1 { font-size:20px; margin:0 0 4px; letter-spacing:-0.01em }
  h2 { font-size:15px; margin:30px 0 10px; text-transform:uppercase; letter-spacing:.08em; color:var(--mute) }
  .lead { margin:0 0 18px; color:var(--mute); max-width:90ch }
  table { border-collapse:collapse; width:100%; margin:6px 0 4px; font-size:13px }
  th,td { text-align:left; padding:5px 8px; border-bottom:1px solid #d9d7cf; vertical-align:top }
  th { color:var(--mute); font-weight:400; text-transform:uppercase; letter-spacing:.06em; font-size:11px }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:16px }
  figure { margin:0; border:1px solid #d9d7cf; background:#fff }
  figure img { display:block; width:100%; height:auto }
  figcaption { padding:7px 10px; font-size:12px; color:var(--mute) }
  .facts { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:10px; margin:10px 0 0 }
  .fact { border:1px solid #d9d7cf; background:#fff; padding:10px 12px }
  .fact b { display:block; font-size:19px; font-weight:500 }
  .fact span { color:var(--mute); font-size:12px }
  .pair { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin:8px 0 22px }
  .hero { margin:12px 0 20px; max-width:980px }
</style></head><body>
<h1>Деревья в 3D-сцене</h1>
<p class="lead">Плоский диск на короткой ножке внутри полигонов зелени: один InstancedMesh +
одна линия контура 1 px на всю сцену. Расстановка детерминированная (мировая сетка от
координат ячейки), шаг едет за высотой кадра, вдали кроны мельчают и отключаются.</p>
${hero ? `<figure class="hero"><a href="${hero}"><img src="${hero}" alt="деревья крупно"></a>
<figcaption>Крупно: диск на ножке, чернильная обводка 1 px, редкая кислота — язык r01.</figcaption></figure>` : ""}
<div class="facts">
  <div class="fact"><b>${featured.pixels.crownPercent + " %"}</b><span>кадра — диски крон (Сокольники, H 760)</span></div>
  <div class="fact"><b>${featured.ink?.devicePx ?? "—"} px</b><span>толщина чернильной обводки (DPR1)</span></div>
  <div class="fact"><b>${featured.pixels.contrast.ground ?? "—"}:1</b><span>контраст кроны к грунту (WCAG)</span></div>
  <div class="fact"><b>${featured.pixels.contrast["house-cream"] ?? "—"}:1</b><span>контраст кроны к кремовому дому</span></div>
  <div class="fact"><b>${fmt(featured.frame.trees)}</b><span>деревьев в кадре (Сокольники, 1280×720)</span></div>
  <div class="fact"><b>${featured.measure.fps} fps</b><span>p95 ${featured.measure.p95} мс</span></div>
</div>
${compare ? `<h2>было / стало</h2>${compare}<p class="lead">Один вид, один свет: слева сборка feat/plate-city, справа — эта ветка.</p>` : ""}
${sections}
</body></html>`;
}

/* ------------------------------------------------------------------ diff */

/** Разница двух PNG: доля пикселей, где канал уехал больше порога. */
async function diffFrames(a, b) {
  const first = await sharp(a).raw().toBuffer({ resolveWithObject: true });
  const second = await sharp(b).raw().toBuffer({ resolveWithObject: true });
  if (first.info.width !== second.info.width || first.info.height !== second.info.height) {
    return { error: `размеры разные: ${first.info.width}×${first.info.height} / ${second.info.width}×${second.info.height}` };
  }
  const total = first.info.width * first.info.height;
  let changed = 0;
  let sum = 0;
  let max = 0;
  for (let i = 0; i < total; i++) {
    const d = Math.max(
      Math.abs(first.data[i * 3] - second.data[i * 3]),
      Math.abs(first.data[i * 3 + 1] - second.data[i * 3 + 1]),
      Math.abs(first.data[i * 3 + 2] - second.data[i * 3 + 2]),
    );
    sum += d;
    if (d > max) max = d;
    if (d > 2) changed++;
  }
  return {
    pixels: total,
    changed,
    percent: +((changed / total) * 100).toFixed(3),
    mean: +(sum / total).toFixed(3),
    max,
  };
}

async function runDiff() {
  const treesDir = join(WEB_ROOT, "shots", "trees");
  const baseDir = join(WEB_ROOT, "shots", "trees-base");
  const pairs = [];
  for (const viewport of VIEWPORTS) {
    const name = `${viewport.width}x${viewport.height}`;
    for (const kind of ["default", "default-t1200", "h760", "h5000", "h30000", "h56000", "park"]) {
      pairs.push({ viewport: viewport.id, kind, file: `${kind}-${name}.png` });
    }
  }
  const out = [];
  for (const pair of pairs) {
    const treesFile = join(treesDir, `trees-${pair.file}`);
    const baseFile = join(baseDir, `base-${pair.file}`);
    let diff;
    try {
      diff = await diffFrames(treesFile, baseFile);
    } catch (error) {
      diff = { error: String(error) };
    }
    out.push({ ...pair, ...diff });
    if (!diff.error) {
      console.log(
        `[diff] ${pair.viewport} ${pair.kind}: изменилось ${fmt(diff.changed)} px ` +
          `из ${fmt(diff.pixels)} (${diff.percent} %), средняя Δ ${diff.mean}, максимум ${diff.max}`,
      );
    } else {
      console.log(`[diff] ${pair.viewport} ${pair.kind}: ${diff.error}`);
    }
  }
  writeFileSync(join(treesDir, "diff.json"), JSON.stringify({ pairs: out }, null, 2));
  return out;
}

/* ------------------------------------------------------------------ main */

/**
 * Галерея по готовым отчётам: кадры этой сборки и базовой (feat/plate-city).
 * Крупный план собирается из уже снятого кадра парка — вокруг измеренного
 * дерева, а не «где-то там»: координаты берутся из отчёта (sample.cssX/cssY).
 */
async function buildGallery() {
  const dirs = [
    { dir: "trees", file: "report-trees.json" },
    { dir: "trees-base", file: "report-base.json" },
  ];
  const reports = [];
  for (const entry of dirs) {
    try {
      reports.push(JSON.parse(readFileSync(join(WEB_ROOT, "shots", entry.dir, entry.file), "utf8")));
    } catch {
      console.log(`нет отчёта: ${entry.dir}/${entry.file}`);
    }
  }
  if (reports.length === 0) throw new Error("нечего показывать: отчётов нет");
  const trees = reports.find((report) => report.tag === "trees") ?? reports[0];
  // Крупный план — с телефонного кадра (DPR2): диск там 10–24 устройства-пикселя,
  // увеличение читаемое, без «мыла» из одного пикселя на четыре.
  const park =
    trees.views.find((view) => view.view === "park" && view.viewport === "phone") ??
    trees.views.find((view) => view.view === "park" && view.viewport === "desktop");
  let hero = null;
  if (park?.sample?.cssX) {
    const src = join(WEB_ROOT, "shots", "trees", park.file);
    const meta = await sharp(src).metadata();
    const dpr = meta.width / park.sample.width;
    const boxWidth = Math.min(meta.width, Math.round(260 * dpr));
    const boxHeight = Math.min(meta.height, Math.round(170 * dpr));
    const left = Math.max(0, Math.min(meta.width - boxWidth, Math.round(park.sample.cssX * dpr - boxWidth / 2)));
    const top = Math.max(0, Math.min(meta.height - boxHeight, Math.round(park.sample.cssY * dpr - boxHeight / 2)));
    hero = "crop-park.png";
    await sharp(src)
      .extract({ left, top, width: boxWidth, height: boxHeight })
      .resize({ width: 1040, kernel: "nearest" })
      .toFile(join(WEB_ROOT, "shots", "trees", hero));
  }
  writeFileSync(join(WEB_ROOT, "shots", "trees", "gallery.html"), gallery(reports, { hero }));
  console.log(`галерея: ${join(WEB_ROOT, "shots", "trees", "gallery.html")}`);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (process.argv.includes("--diff")) {
    await runDiff();
    return;
  }
  if (process.argv.includes("--gallery")) {
    await buildGallery();
    return;
  }
  const report = {
    tag: TAG,
    base: BASE,
    sha: process.env.TREES_SHA ?? "",
    note: process.env.TREES_NOTE ?? "",
    views: [],
    errors: [],
    gpu: null,
  };
  const browser = await chromium.launch({
    // По умолчанию — окно с настоящим GPU: в headless Chromium WebGL уходит в
    // SwiftShader и fps врёт (то же правило, что в plate-city-shots.mjs).
    headless: process.env.TREES_HEADLESS === "1",
    args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
  });
  try {
    for (const viewport of VIEWPORTS) await runViewport(browser, viewport, report);
  } finally {
    await browser.close();
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `report-${TAG}.json`), JSON.stringify(report, null, 2));
  const worst = Math.max(...report.views.map((v) => v.measure.p95));
  console.log(`готово: ${report.views.length} кадров, худший p95 ${r1(worst)} мс, report-${TAG}.json`);
  if (report.errors.length > 0) console.log("ошибки консоли:", report.errors.join(" | "));
  if (process.env.TREES_GALLERY === "1") await buildGallery();
}

await main();
