#!/usr/bin/env node
// ── look-slate-tone · откуда берутся числа «серо-шиферной крыши» ───────────────
//
// Четвёртая ось сходства (`?look=next`): у 14 дневных референсов между бумагой и
// краской есть нейтральный слой — серо-шиферные крыши, 34,2–49,6 % силуэта.
// У нас его нет (5,6–10,9 %), а бумага перелетела (59,4 % на десктопе, 70,8 на
// телефоне против максимума 56,4). Этот скрипт считает ДВА неизвестных правки:
//
//   1) ТОН крыши. Не на глаз: (а) тон берётся равным медиане L* нейтральной
//      середины самих референсов; (б) он переводится в токен через ИЗМЕРЕННЫЙ
//      множитель света крыши (шейдер даёт пиксель = toSrgb(линейный токен × свет),
//      поэтому токен = линейный пиксель / свет). ΔL* крыши к стене считается по
//      пикселям кадра, а не по токенам.
//
//   2) ОХВАТ. Сколько крыш можно посереть, чтобы «середина» попала в 34–50 %, а
//      бумага — в 21–56 %. Здесь важная арифметика: у крыши и стены ОДИН цвет
//      бумаги, поэтому перенос крыши из бумаги в середину сохраняет сумму
//      бумага+середина. Замер даёт эту сумму (десктоп 70,3 пп), значит середина
//      ≥ 34 ОГРАНИЧИВАЕТ бумагу сверху (≤ 36,3), и «бумага ≈ 45–50 %» вместе с
//      «середина ≥ 34 %» на одном кадре недостижимы. Ниже это печатается как
//      окно допустимого охвата, а не как подгонка.
//
// Вход: кадры baseline-сборки `?look=next` (AUDIT_DIR) + архив домов
// `public/data/buildings.pmtiles`. Выход: `shots/look-slate/tone.json` + таблицы.
//
//   AUDIT_DIR=look-slate/before node scripts/look-slate-tone.mjs
//   (кадры снимает `node scripts/ink-audit.mjs shots` с AUDIT_QUERY=look=next)
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(WEB_ROOT, "shots", "look-slate");
const REFS_DIR = join(WEB_ROOT, "..", "design", "refs3d");
const BEFORE = join(WEB_ROOT, "shots", process.env.AUDIT_DIR ?? "look-slate/before");
const OUT = join(SHOTS, "tone.json");
const DATA_PORT = Number(process.env.DATA_PORT ?? 4197);

/* ═══════════════════════════════ цвет (как в ink-audit) ═══════════════════════ */

const toLin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (c) => {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
};
const hex8 = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
const linOfHex = (hex) => [1, 3, 5].map((i) => toLin(parseInt(hex.slice(i, i + 2), 16)));

function lab(r, g, b) {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const X = R * 0.4124564 + G * 0.3575761 + B * 0.1804375;
  const Y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const Z = R * 0.0193339 + G * 0.119192 + B * 0.9503041;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t) / 116 + 16 / 116);
  const fx = f(X / 0.95047), fy = f(Y), fz = f(Z / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const chroma = (L) => Math.hypot(L[1], L[2]);
const lstarOfSrgb = (rgb) => lab(rgb[0], rgb[1], rgb[2])[0];

/* ═══════════════════════ 1. тон: медиана середины референсов ══════════════════ */

/**
 * Пиксели «нейтральной середины» на референсе: C* ≤ 12 и 35 ≤ L* < 80 — ровно
 * те, что ink-audit кладёт в нейтральную середину. Медиана берётся по площади
 * 14 дневных кадров (r06 «ночь» и r07 «закат» исключены: наши кадры в 13:00).
 */
async function refsMidTone() {
  const files = readdirSync(REFS_DIR)
    .filter((f) => /^r\d+\.(jpg|png)$/i.test(f) && f !== "r06.jpg" && f !== "r07.jpg")
    .sort();
  const rows = [];
  for (const file of files) {
    const { data, info } = await sharp(join(REFS_DIR, file)).removeAlpha().toColourspace("srgb").raw()
      .toBuffer({ resolveWithObject: true });
    const ch = info.channels;
    const values = [];
    for (let p = 0, i = 0; p < info.width * info.height; p += 1, i += ch) {
      const L = lab(data[i], data[i + 1], data[i + 2]);
      if (chroma(L) <= 12 && L[0] >= 35 && L[0] < 80) values.push(L[0]);
    }
    values.sort((a, b) => a - b);
    rows.push({ file, share: (values.length / (info.width * info.height)) * 100, median: values[values.length >> 1] ?? null });
  }
  const medians = rows.map((r) => r.median).filter((v) => v !== null).sort((a, b) => a - b);
  return { rows, median: medians[medians.length >> 1], min: medians[0], max: medians[medians.length - 1] };
}

/* ═════════════════ 2. свет крыши из уже отрендеренного кадра ══════════════════ */

/**
 * Свет кровли шейдер считает как `base = vColor × lightNorm`, вывод — `toSrgb`.
 * Значит lightNorm = линейный(pixel) / линейный(токен). Токен краски известен из
 * кода (`LOOK_NEXT.accent`), пиксель — мода крыши-краски на кадре `before`.
 * Ничего не подбираем: это деление двух известных величин по каналу, потом
 * медиана по кадрам (крыша горизонтальна, свет у неё один на весь город).
 */
function measureRoofLight(framePath, maskPath, accentHex) {
  return (async () => {
    const scene = await sharp(framePath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const mask = await sharp(maskPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const ch = scene.info.channels;
    const src = new Map();
    for (let p = 0; p < scene.info.width * scene.info.height; p += 1) {
      if (mask.data[p * mask.info.channels + 1] <= 200) continue; // только крыши
      const key = `${scene.data[p * ch]},${scene.data[p * ch + 1]},${scene.data[p * ch + 2]}`;
      src.set(key, (src.get(key) ?? 0) + 1);
    }
    const tokenLin = linOfHex(accentHex);
    const ratios = [];
    // Мода крыши, ближайшая к краске по цвету (не белая бумага, не ink, не AA).
    const accentSrgb = [1, 3, 5].map((i) => parseInt(accentHex.slice(i, i + 2), 16));
    const candidates = [...src.entries()]
      .map(([key, n]) => ({ rgb: key.split(",").map(Number), n }))
      .filter((c) => c.n > 500 && Math.abs(c.rgb[0] - c.rgb[1]) > 30)
      .sort((a, b) => b.n - a.n);
    for (const c of candidates) {
      const per = c.rgb.map((v, k) => (v > 2 ? toLin(v) / tokenLin[k] : null));
      const usable = per.filter((v) => v !== null);
      if (usable.length < 3) continue;
      ratios.push({ rgb: c.rgb, light: usable.sort((a, b) => a - b)[1] });
    }
    return { ratios, accentSrgb };
  })();
}

/* ═══════════════════ 3. база: доли внутри силуэта по кадрам ══════════════════ */

const T = { paperL: 80, inkL: 35, neutralC: 12, paintC: 20 };

/** Классификация пикселя кадра — ровно пороги ink-audit. */
function bucketOf(rgb) {
  const L = lab(rgb[0], rgb[1], rgb[2]);
  const C = chroma(L);
  if (C <= T.neutralC) {
    if (L[0] >= T.paperL) return "paper";
    if (L[0] < T.inkL) return "ink";
    return "mid";
  }
  return C >= T.paintC ? "paint" : "mid";
}

/** Разбор кадра: доли по классам + сколько площади крыши ещё бумажная. */
async function frameStats(name) {
  const scene = await sharp(join(BEFORE, `${name}-scene.png`)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const mask = await sharp(join(BEFORE, `${name}-mask.png`)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const ch = scene.info.channels;
  const mch = mask.info.channels;
  const W = scene.info.width, H = scene.info.height;
  const acc = { paper: 0, mid: 0, paint: 0, ink: 0, total: 0, roof: 0, wall: 0 };
  /** Площадь бумажной крыши: крыша, у которой пиксель — лист (все каналы ≥ 250). */
  let paperRoof = 0;
  const roofColors = new Map();
  const wallL = [];
  for (let p = 0; p < W * H; p += 1) {
    const m = p * mch;
    const r = mask.data[m], g = mask.data[m + 1];
    const cover = Math.min(1, (r + g) / 255);
    if (cover <= 0.002) continue;
    acc.total += cover;
    acc.roof += (g / 255) * cover;
    acc.wall += (r / 255) * cover;
    const rgb = [scene.data[p * ch], scene.data[p * ch + 1], scene.data[p * ch + 2]];
    acc[bucketOf(rgb)] += cover;
    if (g > 200) {
      const key = rgb.join(",");
      roofColors.set(key, (roofColors.get(key) ?? 0) + 1);
      if (rgb[0] >= 250 && rgb[1] >= 250 && rgb[2] >= 250) paperRoof += cover;
    } else if (r > 200) {
      // Стена: L* считаем только по БУМАЖНОЙ стене (класс paper), иначе медиану
      // утаскивают проёмы окон (они тоже лежат в маске стен и они ink).
      const wallPixel = lab(rgb[0], rgb[1], rgb[2]);
      if (chroma(wallPixel) <= T.neutralC && wallPixel[0] >= T.paperL) wallL.push(wallPixel[0]);
    }
  }
  const top = [...roofColors.entries()].sort((a, b) => b[1] - a[1]);
  wallL.sort((a, b) => a - b);
  const pct = (v) => (v / acc.total) * 100;
  return {
    name,
    total: acc.total,
    paper: pct(acc.paper), mid: pct(acc.mid), paint: pct(acc.paint), ink: pct(acc.ink),
    wallShare: pct(acc.wall), roofShare: pct(acc.roof),
    paperRoof: pct(paperRoof),
    wallL: { p10: wallL[Math.floor(wallL.length * 0.1)], p50: wallL[wallL.length >> 1], p90: wallL[Math.floor(wallL.length * 0.9)] },
    roofColorsTop: top.slice(0, 3).map(([k, n]) => `${k}×${n}`),
  };
}

/* ═══════════════ 4. данные: площадь застройки по классам (окно камеры) ═══════ */

const ORIGIN = { lat: 55.79004, lon: 37.69255 };
const M_PER_DEG_LAT = 110540;
const M_PER_DEG_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const lonAt = (x) => ORIGIN.lon + x / M_PER_DEG_LON;
const latAt = (z) => ORIGIN.lat - z / M_PER_DEG_LAT;
const tileXForLon = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const tileYForLat = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};
const VIEW = { cx: 325, cz: 240, spanX: 900, spanZ: 650 };
const ZOOM = 14, TILE_EXTENT = 16384, MIN_AREA = 20;

const ringArea = (pts) => {
  let a = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    a += x0 * y1 - x1 * y0;
  }
  return Math.abs(a) / 2;
};
const pointInRing = (x, y, pts) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i += 1) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** Площадь застройки по каждому дому в окне камеры: балл, высота, м². */
async function buildingAreas() {
  const server = spawn(process.execPath, [join(WEB_ROOT, "scripts", "serve-test.mjs"), join(WEB_ROOT, "public"), String(DATA_PORT)], {
    cwd: WEB_ROOT, stdio: "ignore",
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    let ready = false;
    for (let i = 0; i < 60 && !ready; i += 1) {
      try {
        ready = (await fetch(`http://127.0.0.1:${DATA_PORT}/data/buildings.pmtiles`, { method: "HEAD" })).ok;
      } catch { await sleep(200); }
    }
    if (!ready) throw new Error("сервер данных не поднялся");
    const archive = new PMTiles(`http://127.0.0.1:${DATA_PORT}/data/buildings.pmtiles`);
    const tx0 = Math.floor(tileXForLon(lonAt(VIEW.cx - VIEW.spanX), ZOOM));
    const tx1 = Math.floor(tileXForLon(lonAt(VIEW.cx + VIEW.spanX), ZOOM));
    const ty0 = Math.floor(tileYForLat(latAt(VIEW.cz - VIEW.spanZ), ZOOM));
    const ty1 = Math.floor(tileYForLat(latAt(VIEW.cz + VIEW.spanZ), ZOOM));
    const rows = [];
    for (let tx = tx0; tx <= tx1; tx += 1) {
      for (let ty = ty0; ty <= ty1; ty += 1) {
        const t = await archive.getZxy(ZOOM, tx, ty);
        if (!t) continue;
        const layer = new VectorTile(new PbfReader(new Uint8Array(t.data))).layers.buildings;
        if (!layer) continue;
        const extent = layer.extent || TILE_EXTENT;
        for (let i = 0; i < layer.length; i += 1) {
          const f = layer.feature(i);
          if (f.type !== 3) continue;
          const geom = f.loadGeometry();
          if (!geom.length) continue;
          const rings = geom.map((r) => r.map((p) => [p.x, p.y])).filter((r) => r.length >= 3);
          if (!rings.length) continue;
          const xs = rings.flat().map((p) => p[0]);
          const ys = rings.flat().map((p) => p[1]);
          const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
          if (box[2] <= 0 || box[0] >= extent || box[3] <= 0 || box[1] >= extent) continue;
          const sorted = [...rings].sort((a, b) => ringArea(b) - ringArea(a));
          let area = ringArea(sorted[0]);
          for (const r of sorted.slice(1)) if (pointInRing(r[0][0], r[0][1], sorted[0])) area -= ringArea(r);
          if (area < MIN_AREA) continue;
          const p = f.properties ?? {};
          const num = (v) => {
            if (v === null || v === undefined || v === "") return null;
            const n = Number(v);
            return Number.isFinite(n) ? n : null;
          };
          const levels = num(p.levels) !== null && num(p.levels) >= 1 && num(p.levels) <= 60 ? Math.round(num(p.levels)) : null;
          const hRaw = num(p.height);
          const height = hRaw !== null && hRaw > 0 ? Math.min(hRaw, 300) : levels !== null ? Math.min(levels * 3, 300) : 12;
          rows.push({ area, index: num(p.index), height });
        }
      }
    }
    return rows;
  } finally {
    server.kill();
  }
}

/* ══════════════════════════════ 5. сведение ══════════════════════════════════ */

const PAINT_MIN = 6.2; // LOOK_NEXT.paintMin
/** Высоты, по которым можно резать «крыша серая» (полосы этажности проекта). */
const HEIGHT_CUTS = [0, 6.5, 9.5, 16.5, 28.5];
const CUT_LABEL = { 0: "все непокрашенные", 6.5: "3+ эт. (h > 6,5 м)", 9.5: "4+ эт.", 16.5: "6+ эт.", 28.5: "10+ эт." };

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  if (!existsSync(BEFORE)) throw new Error(`нет кадров ${BEFORE}: сначала ink-audit shots с AUDIT_QUERY=look=next`);

  const metrics = JSON.parse(readFileSync(join(BEFORE, "metrics.json"), "utf8"));
  const accentHex = /LOOK_NEXT[\s\S]*?accent:\s*"(#[0-9A-Fa-f]{6})"/.exec(
    readFileSync(join(WEB_ROOT, "app", "v3d", "color-modes.ts"), "utf8"),
  )?.[1];
  if (!accentHex) throw new Error("не нашёл LOOK_NEXT.accent в color-modes.ts");

  const refs = await refsMidTone();
  const frames = [];
  for (const f of metrics.frames) frames.push(await frameStats(f.name));

  const light = await measureRoofLight(
    join(BEFORE, `${frames[0].name}-scene.png`),
    join(BEFORE, `${frames[0].name}-mask.png`),
    accentHex,
  );
  const lights = light.ratios.map((r) => r.light).sort((a, b) => a - b);
  // Крыша одной краски даёт одну моду на кадр: медиана по найденным модам.
  const roofLight = lights[lights.length >> 1];
  if (!Number.isFinite(roofLight)) throw new Error("не измерил свет крыши: на кадре нет краски");

  // Проверка обратимости: токен → пиксель при измеренном свете.
  const pixelFromToken = (tokenHex) => linOfHex(tokenHex).map((c) => toSrgb(c * roofLight) * 255);
  const accentCheck = pixelFromToken(accentHex).map(Math.round);

  const rows = await buildingAreas();
  const totalArea = rows.reduce((s, r) => s + r.area, 0);
  const unpainted = rows.filter((r) => r.index === null || !(r.index >= PAINT_MIN));
  const unpaintedArea = unpainted.reduce((s, r) => s + r.area, 0);

  // Окно допустимого охвата: середина 34–50 и бумага 21–56 на КАЖДОМ кадре.
  // slate = Δ бумаги = Δ середины (сумма сохраняется), поэтому:
  const MID = [34, 50], PAPER = [21, 56];
  const feasible = frames.map((f) => {
    const lo = Math.max(MID[0] - f.mid, PAPER[1] - f.paper, 0);
    const hi = Math.min(MID[1] - f.mid, f.paper - PAPER[0]);
    return { name: f.name, low: lo, high: hi, ofPaperRoof: [lo / f.paperRoof, hi / f.paperRoof] };
  });
  const lo = Math.max(...feasible.map((f) => f.ofPaperRoof[0]));
  const hi = Math.min(...feasible.map((f) => f.ofPaperRoof[1]));

  const cuts = HEIGHT_CUTS.map((cut) => {
    const area = unpainted.filter((r) => r.height > cut).reduce((s, r) => s + r.area, 0);
    const f = area / unpaintedArea;
    const predicted = frames.map((frame) => {
      const moved = frame.paperRoof * f;
      return { name: frame.name, mid: frame.mid + moved, paper: frame.paper - moved };
    });
    const inside = predicted.every((p) => p.mid >= MID[0] && p.mid <= MID[1] && p.paper >= PAPER[0] && p.paper <= PAPER[1]);
    return { cut, label: CUT_LABEL[cut], share: f, areaPct: (area / totalArea) * 100, predicted, inside };
  });

  // Тон: медиана середины референсов, но не ниже 45 (иначе ΔL* к стене падает)
  // и не выше 76 (иначе пиксель уезжает в бумагу при смене высоты солнца).
  const targetL = Math.max(45, Math.min(76, refs.median));
  const yTarget = ((targetL + 16) / 116) ** 3;
  // Прохладный нейтральный (серо-шиферный): лёгкий сдвиг в синий, C* остаётся «1.
  const tint = [0.97, 0.99, 1.04];
  const tintY = 0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2];
  const pixelLin = tint.map((c) => (c * yTarget) / tintY);
  const pixelSrgb = pixelLin.map((c) => Math.round(toSrgb(c) * 255));
  const pixelLab = lab(pixelSrgb[0], pixelSrgb[1], pixelSrgb[2]);
  // Токен — обратное деление на свет: на кадре он даст ровно этот пиксель.
  const tokenSrgb = pixelLin.map((c) => Math.round(toSrgb(Math.min(1, c / roofLight)) * 255));
  const tokenHex = hex8(tokenSrgb);
  const tokenLab = lab(tokenSrgb[0], tokenSrgb[1], tokenSrgb[2]);
  const wallL = frames[0].wallL;
  const insideCuts = cuts.filter((c) => c.inside);
  const chosen = insideCuts.length
    ? insideCuts.sort(
      (a, b) =>
        Math.abs(a.predicted.reduce((s, p) => s + p.mid, 0) / a.predicted.length - 40) -
        Math.abs(b.predicted.reduce((s, p) => s + p.mid, 0) / b.predicted.length - 40),
    )[0]
    : cuts[0];

  /**
   * Проверка замкнутого контура: модель по архиву считает охват ПО ПЛОЩАДИ
   * застройки в окне камеры 900×650 м. Кадр показывает другое поле (у телефона
   * оно уже, у квартала плотнее), поэтому фактический перенос бумаги в середину
   * на кадре систематически больше модельного. Здесь он измеряется по паре
   * прогонов `before` → `after` (разница бумаги = перенос), и печатается
   * отношение факт/модель — это и есть поправка, из-за которой порог среза
   * пришлось уточнить замером (6,5 → 9,5 м), а не взять из модели.
   */
  const afterDir = join(WEB_ROOT, "shots", process.env.SLATE_AFTER ?? "look-slate/after");
  let measured = null;
  if (existsSync(join(afterDir, "metrics.json"))) {
    const afterMetrics = JSON.parse(readFileSync(join(afterDir, "metrics.json"), "utf8"));
    const cutLabel = Object.entries(CUT_LABEL).find(([k]) => Number(k) === Number(process.env.SLATE_CUT ?? 9.5))?.[1] ?? "—";
    measured = {
      cut: Number(process.env.SLATE_CUT ?? 9.5),
      label: cutLabel,
      dir: afterDir,
      frames: frames.map((f) => {
        const a = afterMetrics.frames.find((x) => x.name === f.name);
        const moved = f.paper - a.inside.paper;
        return {
          name: f.name,
          paper: a.inside.paper,
          mid: a.inside.neutralMid,
          moved,
          coverage: moved / f.paperRoof,
          modelShare: cuts.find((c) => c.cut === Number(process.env.SLATE_CUT ?? 9.5))?.share ?? null,
          ok: a.inside.neutralMid >= MID[0] && a.inside.neutralMid <= MID[1] && a.inside.paper >= PAPER[0] && a.inside.paper <= PAPER[1],
        };
      }),
    };
  }

  const shippedShare = cuts.find((c) => c.cut === (measured?.cut ?? 9.5))?.share ?? null;

  const report = {
    refs,
    paint: { token: accentHex, measuredPixel: accentCheck, light: roofLight },
    frames: frames.map((f) => ({ ...f, forecast: chosen.predicted.find((p) => p.name === f.name) ?? null })),
    feasible,
    feasibleShare: { low: lo, high: hi },
    cuts,
    chosen: { cut: chosen.cut, label: chosen.label, share: chosen.share, inside: chosen.inside, predicted: chosen.predicted },
    model: { chosenByModel: chosen.cut, note: "модель по архиву: охват = площадь застройки в окне 900×650 м" },
    shipped: { cut: measured?.cut ?? 9.5, label: measured?.label ?? CUT_LABEL[9.5], archiveShare: shippedShare },
    measured,
    tone: {
      targetL, refMedianL: refs.median,
      pixel: hex8(pixelSrgb), pixelSrgb, pixelLab: pixelLab.map((v) => Math.round(v * 10) / 10), pixelChroma: chroma(pixelLab),
      token: tokenHex, tokenSrgb, tokenLab: tokenLab.map((v) => Math.round(v * 10) / 10), tokenChroma: chroma(tokenLab),
      roofPixelL: pixelLab[0], wallL, deltaL: wallL.p50 - pixelLab[0], deltaLDarkest: wallL.p10 - pixelLab[0],
      roofLight,
    },
  };
  writeFileSync(OUT, JSON.stringify(report, null, 2), "utf8");

  /* ─────────────────────────────── печать ─────────────────────────────── */
  console.log(`\nкадры (baseline ?look=next): ${BEFORE}`);
  console.log("── тон: медиана нейтральной середины референсов ──");
  console.log(`  ${refs.rows.map((r) => `${r.file}:${r.median?.toFixed(1)}`).join(" ")}`);
  console.log(`  медиана L* = ${refs.median.toFixed(1)} (${refs.min.toFixed(1)}…${refs.max.toFixed(1)}) → цель L* пикселя крыши ${targetL.toFixed(1)}`);
  console.log(`  свет крыши измерен по краске ${accentHex}: ${roofLight.toFixed(3)} (токен ${accentHex} → пиксель ${pixelFromToken(accentHex).map(Math.round).join(",")} на кадре)`);
  console.log(`  пиксель ${hex8(pixelSrgb)} L* ${pixelLab[0].toFixed(1)} C* ${chroma(pixelLab).toFixed(1)}`);
  console.log(`  токен   ${tokenHex} L* ${tokenLab[0].toFixed(1)} C* ${chroma(tokenLab).toFixed(1)}  (пиксель = токен × ${roofLight.toFixed(3)})`);
  console.log(`  ΔL* к стене: ${(wallL.p50 - pixelLab[0]).toFixed(1)} (медиана стены ${wallL.p50.toFixed(1)}) · ${(wallL.p10 - pixelLab[0]).toFixed(1)} (тёмная стена ${wallL.p10.toFixed(1)}) — норма ≥ 7`);
  console.log("\n── кадры: доли внутри силуэта и площадь бумажной крыши ──");
  for (const f of frames) {
    console.log(`  ${f.name}: бумага ${f.paper.toFixed(1)} · середина ${f.mid.toFixed(1)} · краска ${f.paint.toFixed(1)} · ink ${f.ink.toFixed(1)}`);
    console.log(`    силуэт: стены ${f.wallShare.toFixed(1)} / крыши ${f.roofShare.toFixed(1)} · бумажная крыша ${f.paperRoof.toFixed(1)} пп · стена L* p10/p50/p90 ${f.wallL.p10.toFixed(1)}/${f.wallL.p50.toFixed(1)}/${f.wallL.p90.toFixed(1)}`);
  }
  console.log("\n── арифметика: бумага+середина сохраняется, поэтому окно охвата ──");
  for (const f of feasible) {
    console.log(`  ${f.name}: сумма бумага+середина ${(frames.find((x) => x.name === f.name).paper + frames.find((x) => x.name === f.name).mid).toFixed(1)} пп → перенос крыши в середину допустим в ${f.low.toFixed(1)}…${f.high.toFixed(1)} пп (= ${(f.ofPaperRoof[0] * 100).toFixed(0)}…${(f.ofPaperRoof[1] * 100).toFixed(0)} % бумажной крыши)`);
  }
  console.log(`  ОБЩЕЕ окно: ${lossPercent(lo)}…${lossPercent(hi)} бумажной крыши`);
  console.log("\n── варианты охвата (площадь застройки из архива) ──");
  for (const c of cuts) {
    console.log(
      `  ${c.label.padEnd(22)} непокрашенной площади ${(c.share * 100).toFixed(0).padStart(3)} % → ` +
      c.predicted.map((p) => `${p.name.split("-")[0]}: середина ${p.mid.toFixed(1)} / бумага ${p.paper.toFixed(1)}`).join(" · ") +
      (c.inside ? "  ✓ в диапазоне" : "  ✗"),
    );
  }
  console.log(`\nJSON: ${OUT}`);
  if (measured) {
    console.log(`\n── замкнутый контур: измерено на сборке со срезом «${measured.label}» ──`);
    for (const m of measured.frames) {
      console.log(
        `  ${m.name}: бумага ${m.paper.toFixed(1)} · середина ${m.mid.toFixed(1)} · перенос ${m.moved.toFixed(1)} пп ` +
        `= ${(m.coverage * 100).toFixed(0)} % бумажной крыши ` +
        `(модель по архиву ${(m.modelShare * 100).toFixed(0)} %, факт/модель ${(m.coverage / m.modelShare).toFixed(2)})` +
        (m.ok ? "  ✓ в 34–50 и 21–56" : "  ✗"),
      );
    }
    console.log(`  сборка, где срез 6,5 м перелетел: телефон 91 % бумажной крыши → середина 52,4 > 50; поэтому порог уточнён замером до ${measured.cut} м`);
  }
}

const lossPercent = (v) => `${(v * 100).toFixed(0)} %`;

await main();
