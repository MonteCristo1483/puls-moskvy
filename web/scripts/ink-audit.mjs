#!/usr/bin/env node
// ── ink-audit · замер «внутри силуэта города» ─────────────────────────────────
//
// Сравнить НАШИ кадры 3D-сцены с референсами (design/refs3d/r01…r16) по одной и
// той же метрике ВНУТРИ силуэта, а не по долям всего кадра. Прошлый замер мерил
// доли кадра и потому сравнивал разный зум с разной рамкой: у нас в кадр попадал
// HUD (чёрные плашки = ink), у референсов — лист-подложка (бумага) и обод плиты
// (ink). Здесь силуэт с обеих сторон — «сам город», без подложки и без обвязки.
//
// Режимы (из `web/`):
//   node scripts/ink-audit.mjs shots   # наши кадры + маски (headed Chromium)
//   node scripts/ink-audit.mjs refs    # референсы + маски
//   node scripts/ink-audit.mjs report  # числа + gallery.html
//   node scripts/ink-audit.mjs all
//
// Наш силуэт снимается с самой сцены: временный проход рендера по той же камере
// (стены = красный, крыши = зелёный, фон = чёрный) поверх window.__v2Scene3d.
// Файлы в app/ не меняются.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(WEB_ROOT, "dist");
const REFS = join(WEB_ROOT, "..", "design", "refs3d");
// AUDIT_DIR — куда писать кадры/числа (дефолт `shots/ink-audit`);
// AUDIT_QUERY — добавка к адресу кадра (например `look=next`), чтобы одним и тем
// же скриптом снять «до» и «после» и сравнить по одной и той же метрике.
const SHOTS = join(WEB_ROOT, "shots", process.env.AUDIT_DIR ?? "ink-audit");
const QUERY = process.env.AUDIT_QUERY ?? "";
const METRICS = join(SHOTS, "metrics.json");
const PORT = Number(process.env.AUDIT_PORT ?? 4193);
const MODE = process.argv[2] ?? "all";

/* ══════════════════════════════════ цвет ═══════════════════════════════════ */

const toLin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
/** sRGB 0…255 → CIE Lab (D65). */
function lab(r, g, b) {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const X = R * 0.4124564 + G * 0.3575761 + B * 0.1804375;
  const Y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const Z = R * 0.0193339 + G * 0.119192 + B * 0.9503041;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t) / 116 + 16 / 116);
  const fx = f(X / 0.95047), fy = f(Y), fz = f(Z / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const dE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Пороги метрик — одни и те же для обеих сторон. */
const T = {
  paperL: 80,      // бумага: светлый нейтральный
  inkL: 35,        // ink: нейтральный тёмный
  neutralC: 12,    // до этой chroma (C*) пиксель «без краски»
  paintC: 20,      // от этой chroma — краска
  clusterDE: 6,    // склейка пятен краски
  clusterMin: 0.8, // кластер считается от 0,8 % площади силуэта
  blobL: 45,       // «оконное пятно»: тёмное и нейтральное
};

/* ════════════════════════════════ картинка ════════════════════════════════ */

async function readRgb(file) {
  const { data, info } = await sharp(file).removeAlpha().toColourspace("srgb").raw()
    .toBuffer({ resolveWithObject: true });
  return { rgb: data, width: info.width, height: info.height, channels: info.channels };
}

/**
 * Метрики внутри маски. `cover[p]` — вес пикселя 0…1: сглаженные кромки маски
 * считаются долями, поэтому площадь не раздувается на 1 px по контуру.
 * `wallCover` — стены (только у нас, из геометрии): нужна доля окон от фасада.
 * `windowCover` — окна (только у нас, из текстуры): точная маска.
 */
function measureInMask({ rgb, channels, width, height, cover, wallCover, windowCover }) {
  const bins = new Float64Array(10);
  let total = 0, paper = 0, ink = 0, paint = 0, neutralMid = 0, wall = 0, win = 0;
  let winL = 0, winLN = 0;
  const clusters = new Map();

  for (let p = 0, i = 0; p < width * height; p += 1, i += channels) {
    const c = cover[p];
    if (c <= 0.002) continue;
    total += c;
    if (wallCover) wall += wallCover[p];
    const L = lab(rgb[i], rgb[i + 1], rgb[i + 2]);
    if (windowCover && windowCover[p] > 0.5) {
      win += c;
      winL += L[0] * c;
      winLN += c;
    }
    const C = Math.hypot(L[1], L[2]);
    bins[Math.min(9, Math.max(0, Math.floor(L[0] / 10)))] += c;
    if (C <= T.neutralC) {
      if (L[0] >= T.paperL) paper += c;
      else if (L[0] < T.inkL) ink += c;
      else neutralMid += c;
    } else if (C >= T.paintC) {
      paint += c;
      const key = `${Math.round(L[0] / 3)},${Math.round(L[1] / 3)},${Math.round(L[2] / 3)}`;
      clusters.set(key, (clusters.get(key) ?? 0) + c);
    } else {
      neutralMid += c;
    }
  }

  const merged = mergeClusters(clusters, T.clusterDE);
  const minArea = (T.clusterMin / 100) * total;
  const big = merged.filter((c) => c.area >= minArea);

  return {
    areaPx: Math.round(total),
    paper: (paper / total) * 100,
    ink: (ink / total) * 100,
    paint: (paint / total) * 100,
    neutralMid: (neutralMid / total) * 100,
    wallShare: wallCover ? (wall / total) * 100 : null,
    windowShareOfWall: windowCover && wall > 0 ? (win / wall) * 100 : null,
    windowShare: windowCover ? (win / total) * 100 : null,
    windowL: winLN > 0 ? winL / winLN : null,
    histogram: Array.from(bins, (v) => (v / total) * 100),
    clusters: big.length,
    clusterPaintArea: (big.reduce((s, c) => s + c.area, 0) / total) * 100,
    clusterList: big.slice(0, 8).map((c) => ({
      share: (c.area / total) * 100,
      lab: c.lab.map((v) => Math.round(v)),
    })),
  };
}

/** Склейка квантованных кластеров краски: жадная, ΔE < порога. */
function mergeClusters(map, threshold) {
  const items = [...map.entries()].map(([key, area]) => {
    const [L, a, b] = key.split(",").map(Number);
    return { lab: [L * 3, a * 3, b * 3], area };
  });
  const used = new Uint8Array(items.length);
  const out = [];
  const order = items.map((_, i) => i).sort((a, b) => items[b].area - items[a].area);
  for (const i of order) {
    if (used[i]) continue;
    used[i] = 1;
    const group = [items[i]];
    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < items.length; j += 1) {
        if (used[j]) continue;
        if (group.some((g) => dE(g.lab, items[j].lab) < threshold)) {
          used[j] = 1;
          group.push(items[j]);
          changed = true;
        }
      }
    }
    const area = group.reduce((s, g) => s + g.area, 0);
    const labAvg = [0, 1, 2].map((k) => group.reduce((s, g) => s + g.lab[k] * g.area, 0) / area);
    out.push({ area, lab: labAvg });
  }
  return out.sort((a, b) => b.area - a.area);
}

/* ════════════════════════════ силуэт референса ════════════════════════════ */

/**
 * Плита диорамы на референсе.
 *   1) подложка листа = медиана цвета рамки 4 px по краям кадра;
 *   2) «не-подложка» = пиксель с ΔE > 6 от подложки;
 *   3) плита = компонент «не-подложки» площадью > 2 % кадра и шириной > 25 %
 *      кадра (у r14/r15 плит четыре — берём все);
 *   4) заливаем внутренность компонента (дыры: дворы, белые крыши) и ужимаем на
 *      толщину обода t = площадь тёмного в компоненте / его периметр.
 * Обод — это «паспарту» диорамы (такая же обвязка, как у нас HUD): в силуэт
 * города он не входит, иначе 15 % «ink» на референсе были бы рамкой.
 */
function buildRefMask(rgb, width, height) {
  const bg = new Float64Array(3);
  {
    const acc = [[], [], []];
    const push = (x, y) => {
      const i = (y * width + x) * 3;
      acc[0].push(rgb[i]); acc[1].push(rgb[i + 1]); acc[2].push(rgb[i + 2]);
    };
    for (let x = 0; x < width; x += 1) {
      for (const y of [0, 1, 2, 3, height - 1, height - 2, height - 3, height - 4]) push(x, y);
    }
    for (let y = 0; y < height; y += 1) {
      for (const x of [0, 1, 2, 3, width - 1, width - 2, width - 3, width - 4]) push(x, y);
    }
    for (let k = 0; k < 3; k += 1) bg[k] = acc[k].sort((a, b) => a - b)[acc[k].length >> 1];
  }
  const bgLab = lab(bg[0], bg[1], bg[2]);
  const notBg = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < width * height; p += 1, i += 3) {
    notBg[p] = dE(lab(rgb[i], rgb[i + 1], rgb[i + 2]), bgLab) > 6 ? 1 : 0;
  }

  const seen = new Int32Array(width * height);
  const comps = [];
  const stack = [];
  let id = 0;
  for (let start = 0; start < notBg.length; start += 1) {
    if (!notBg[start] || seen[start]) continue;
    id += 1;
    stack.length = 0;
    stack.push(start);
    seen[start] = id;
    let area = 0, minX = width, maxX = 0, minY = height, maxY = 0, dark = 0;
    const pixels = [];
    while (stack.length) {
      const p = stack.pop();
      const x = p % width, y = (p - x) / width;
      area += 1;
      pixels.push(p);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && notBg[p - 1] && !seen[p - 1]) { seen[p - 1] = id; stack.push(p - 1); }
      if (x < width - 1 && notBg[p + 1] && !seen[p + 1]) { seen[p + 1] = id; stack.push(p + 1); }
      if (y > 0 && notBg[p - width] && !seen[p - width]) { seen[p - width] = id; stack.push(p - width); }
      if (y < height - 1 && notBg[p + width] && !seen[p + width]) { seen[p + width] = id; stack.push(p + width); }
    }
    for (const p of pixels) {
      const i = p * 3;
      if (lab(rgb[i], rgb[i + 1], rgb[i + 2])[0] < 45) dark += 1;
    }
    comps.push({ area, minX, maxX, minY, maxY, pixels, dark });
  }

  const imgArea = width * height;
  const plates = comps
    .filter((c) => c.area > imgArea * 0.02 && c.maxX - c.minX > width * 0.25)
    .sort((a, b) => b.area - a.area);

  const hull = new Uint8Array(imgArea);
  for (const plate of plates) fillHull(plate, hull, width, height);
  const rimDefault = Number(process.env.AUDIT_RIM ?? 0);
  const rim = rimDefault > 0
    ? rimDefault
    : plates.length
      ? rimThickness(hull, rgb, width, height)
      : 0;
  for (const plate of plates) plate.rim = rim;
  const cover = rim > 0 ? erodeBox(hull, Math.round(rim), width, height) : new Float32Array(imgArea);

  return {
    cover,
    bg: Array.from(bg, (v) => Math.round(v)),
    plates: plates.map((p) => ({
      area: p.area,
      bbox: [p.minX, p.maxX, p.minY, p.maxY],
      rim: Math.round(p.rim * 10) / 10,
      darkShare: p.dark / p.area,
    })),
    hullShare: hull.reduce((s, v) => s + v, 0) / imgArea,
  };
}

/**
 * Толщина обода плиты: от кромки плиты внутрь идёт тёмная полоса (обод), за ней
 * светлая подложка-основание. Меряем длину этой полосы по каждой строке и
 * столбцу (слева/справа/сверху/снизу) и берём медиану — одна цифра на кадр.
 * Обод не «город»: это паспарту диорамы, как HUD у нас.
 */
function rimThickness(hull, rgb, width, height) {
  const runs = [];
  const dark = (x, y) => {
    const i = (y * width + x) * 3;
    return lab(rgb[i], rgb[i + 1], rgb[i + 2])[0] < 52;
  };
  for (let y = 0; y < height; y += 1) {
    // слева → вправо
    for (let x = 0; x < width; x += 1) {
      if (!hull[y * width + x]) continue;
      let n = 0;
      while (x + n < width && hull[y * width + x + n] && dark(x + n, y) && n < 60) n += 1;
      if (n > 0) runs.push(n);
      break;
    }
    // справа → влево
    for (let x = width - 1; x >= 0; x -= 1) {
      if (!hull[y * width + x]) continue;
      let n = 0;
      while (x - n >= 0 && hull[y * width + x - n] && dark(x - n, y) && n < 60) n += 1;
      if (n > 0) runs.push(n);
      break;
    }
  }
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      if (!hull[y * width + x]) continue;
      let n = 0;
      while (y + n < height && hull[(y + n) * width + x] && dark(x, y + n) && n < 60) n += 1;
      if (n > 0) runs.push(n);
      break;
    }
    for (let y = height - 1; y >= 0; y -= 1) {
      if (!hull[y * width + x]) continue;
      let n = 0;
      while (y - n >= 0 && hull[(y - n) * width + x] && dark(x, y - n) && n < 60) n += 1;
      if (n > 0) runs.push(n);
      break;
    }
  }
  runs.sort((a, b) => a - b);
  const med = runs.length ? runs[runs.length >> 1] : 10;
  return Math.max(4, Math.min(40, med));
}

/** Заливка внутренности компонента: по каждой строке от левого до правого края. */
function fillHull(comp, out, width, height) {
  const rows = comp.maxY - comp.minY + 1;
  const rowMin = new Int32Array(rows).fill(1 << 30);
  const rowMax = new Int32Array(rows).fill(-1);
  for (const p of comp.pixels) {
    const x = p % width, y = (p - x) / width;
    const r = y - comp.minY;
    if (x < rowMin[r]) rowMin[r] = x;
    if (x > rowMax[r]) rowMax[r] = x;
  }
  for (let r = 0; r < rows; r += 1) {
    if (rowMax[r] < 0) continue;
    const y = r + comp.minY;
    for (let x = rowMin[r]; x <= rowMax[r]; x += 1) out[y * width + x] = 1;
  }
}

/** Эрозия на r px через интегральное изображение — O(n), а не O(n·r). */
function erodeBox(mask, r, width, height) {
  if (r <= 0) return Float32Array.from(mask);
  const W = width + 1;
  const sum = new Float64Array(W * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += mask[y * width + x];
      sum[(y + 1) * W + (x + 1)] = sum[y * W + (x + 1)] + row;
    }
  }
  const out = new Float32Array(width * height);
  const side = 2 * r + 1;
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - r), y1 = Math.min(height - 1, y + r);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - r), x1 = Math.min(width - 1, x + r);
      const s = sum[(y1 + 1) * W + (x1 + 1)] - sum[y0 * W + (x1 + 1)] - sum[(y1 + 1) * W + x0] + sum[y0 * W + x0];
      out[y * width + x] = s / ((y1 - y0 + 1) * (x1 - x0 + 1)) >= 0.999 ? 1 : 0;
    }
  }
  return out;
}

/**
 * Форма ink: «тонкий» (штрих ≤ 2 px: контур дома, линия) против «площадного»
 * (пятно толще 2 px: проём окна, заливка плиты, плашка ярлыка). Одна эрозия на
 * 1 px: что исчезло — штрих, что осталось — пятно.
 */
function inkShape({ rgb, channels, width, height, cover }) {
  const ink = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < width * height; p += 1, i += channels) {
    if (cover[p] < 0.5) continue;
    const L = lab(rgb[i], rgb[i + 1], rgb[i + 2]);
    if (L[0] < T.inkL && Math.hypot(L[1], L[2]) <= T.neutralC) ink[p] = 1;
  }
  const eroded = erodeBox(ink, 1, width, height);
  let total = 0, thick = 0;
  for (let p = 0; p < width * height; p += 1) total += cover[p];
  for (let p = 0; p < width * height; p += 1) if (eroded[p] > 0.5) thick += 1;
  let inkPx = 0;
  for (let p = 0; p < width * height; p += 1) inkPx += ink[p];
  return {
    thin: ((inkPx - thick) / total) * 100,
    thick: (thick / total) * 100,
  };
}

/**
 * Масштаб штриха: медианная ШИРИНА светлых пятен (крыши/стены без ink) внутри
 * силуэта, в % ширины кадра. Одна и та же мера на обеих сторонах — по ней
 * подбирается высота камеры «как на референсе», а не на глаз.
 */
function textureProxy({ rgb, channels, width, height, cover }) {
  const light = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < width * height; p += 1, i += channels) {
    if (cover[p] <= 0.5) continue;
    const L = lab(rgb[i], rgb[i + 1], rgb[i + 2]);
    const C = Math.hypot(L[1], L[2]);
    if (L[0] >= T.inkL || C > T.neutralC) light[p] = 1;
  }
  const seen = new Uint8Array(width * height);
  const stack = [];
  const widths = [];
  const minArea = Math.max(120, Math.round(0.0002 * width * height));
  for (let start = 0; start < light.length; start += 1) {
    if (!light[start] || seen[start]) continue;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    let area = 0, minX = width, maxX = 0, minY = height, maxY = 0;
    while (stack.length) {
      const p = stack.pop();
      const x = p % width, y = (p - x) / width;
      area += 1;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && light[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
      if (x < width - 1 && light[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
      if (y > 0 && light[p - width] && !seen[p - width]) { seen[p - width] = 1; stack.push(p - width); }
      if (y < height - 1 && light[p + width] && !seen[p + width]) { seen[p + width] = 1; stack.push(p + width); }
    }
    if (area < minArea) continue;
    // Ширина пятна: без отсечки по размеру. Сцепленные кварталы (как на r03)
    // дают широкие пятна — это и есть реальная крупность штриха, а не артефакт.
    const w = maxX - minX + 1, h = maxY - minY + 1;
    widths.push(w);
  }
  widths.sort((a, b) => a - b);
  return {
    patches: widths.length,
    medianWidthPx: widths.length ? widths[widths.length >> 1] : null,
    medianWidthShare: widths.length ? (widths[widths.length >> 1] / width) * 100 : null,
  };
}

/* ═════════════════════════════ референсы ══════════════════════════════════ */

async function analyzeRefs() {
  mkdirSync(join(SHOTS, "refs"), { recursive: true });
  const files = readdirSync(REFS).filter((f) => /^r\d+\.(jpg|png)$/i.test(f)).sort();
  const rows = [];
  for (const file of files) {
    const { rgb, width, height, channels } = await readRgb(join(REFS, file));
    const mask = buildRefMask(rgb, width, height);
    const m = measureInMask({ rgb, channels, width, height, cover: mask.cover });
    const scale = textureProxy({ rgb, channels, width, height, cover: mask.cover });
    const windows = windowBlobs({ rgb, channels, width, height, cover: mask.cover });
    const shape = inkShape({ rgb, channels, width, height, cover: mask.cover });
    await writeMaskOverlay(
      join(SHOTS, "refs", file.replace(/\.[a-z]+$/i, "-mask.png")),
      rgb, channels, width, height, mask.cover, windows.blobs,
    );
    rows.push({
      file, width, height, bg: mask.bg, plates: mask.plates, hullShare: mask.hullShare,
      scale, windowBlobShare: windows.share, windowBlobCount: windows.count, windowBlobL: windows.L,
      inkThin: shape.thin, inkThick: shape.thick, ...m,
    });
    console.log(
      `${file}: силуэт ${(100 * mask.cover.reduce((s, v) => s + v, 0) / (width * height)).toFixed(1)} % кадра · ` +
      `плит ${mask.plates.length} (обод ${mask.plates.map((p) => p.rim.toFixed(0)).join("/") || "—"} px) · ` +
      `бумага ${m.paper.toFixed(1)} · краска ${m.paint.toFixed(1)} (${m.clusters} кл.) · ink ${m.ink.toFixed(1)} · середина ${m.neutralMid.toFixed(1)} · ` +
      `пятно ${scale.medianWidthShare === null ? "—" : scale.medianWidthShare.toFixed(2)} % · ` +
      `оконных пятен ${windows.share.toFixed(1)} % (${windows.count}) · ` +
      `ink штрих ${shape.thin.toFixed(1)} / пятно ${shape.thick.toFixed(1)}`,
    );
    if (process.env.AUDIT_VERBOSE) {
      console.log(`   L*: ${m.histogram.map((v, i) => `${i * 10}–${i * 10 + 10}:${v.toFixed(1)}`).join(" ")}`);
    }
  }
  return rows;
}

/**
 * «Оконные пятна» на референсе: мелкие тёмные нейтральные пятна В СВЕТЛОМ
 * ОКРУЖЕНИИ внутри силуэта. Фасад на растре не выделить, поэтому окна считаем
 * пятнами: на r01 это ровно тёмные проёмы в белых переплётах. Обводка дома
 * (длинная линия) и обод плиты под правило не попадают — они не «в светлом
 * окружении» со всех сторон.
 */
function windowBlobs({ rgb, channels, width, height, cover }) {
  const dark = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < width * height; p += 1, i += channels) {
    if (cover[p] <= 0.5) continue;
    const L = lab(rgb[i], rgb[i + 1], rgb[i + 2]);
    if (L[0] < 48 && Math.hypot(L[1], L[2]) <= T.neutralC) dark[p] = 1;
  }
  const seen = new Uint8Array(width * height);
  const stack = [];
  const scale = width / 1600; // пороги заданы для ширины референса 1600 px
  const maxArea = Math.round(1500 * scale * scale);
  const maxSide = Math.round(60 * scale);
  const blobs = new Uint8Array(width * height);
  let area = 0, count = 0;
  const isLight = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const p = y * width + x;
    if (cover[p] <= 0.5) return false;
    const i = p * channels;
    const L = lab(rgb[i], rgb[i + 1], rgb[i + 2]);
    return L[0] >= 60;
  };
  for (let start = 0; start < dark.length; start += 1) {
    if (!dark[start] || seen[start]) continue;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    let n = 0, minX = width, maxX = 0, minY = height, maxY = 0;
    const pixels = [];
    while (stack.length) {
      const p = stack.pop();
      const x = p % width, y = (p - x) / width;
      n += 1;
      pixels.push(p);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && dark[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
      if (x < width - 1 && dark[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
      if (y > 0 && dark[p - width] && !seen[p - width]) { seen[p - width] = 1; stack.push(p - width); }
      if (y < height - 1 && dark[p + width] && !seen[p + width]) { seen[p + width] = 1; stack.push(p + width); }
    }
    const w = maxX - minX + 1, h = maxY - minY + 1;
    if (n > maxArea || w > maxSide || h > maxSide) continue;
    // Светлое окружение: доля светлого в рамке 2 px вокруг пятна.
    let lightRing = 0, ring = 0;
    for (let y = minY - 2; y <= maxY + 2; y += 1) {
      for (let x = minX - 2; x <= maxX + 2; x += 1) {
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) continue;
        ring += 1;
        if (isLight(x, y)) lightRing += 1;
      }
    }
    if (ring === 0 || lightRing / ring < 0.55) continue;
    area += n;
    count += 1;
    for (const p of pixels) blobs[p] = 1;
  }
  const coverSum = cover.reduce((s, v) => s + v, 0);
  // Светлота найденных пятен — чтобы сравнить с L* наших проёмов.
  let lSum = 0, lN = 0;
  for (let p = 0, i = 0; p < width * height; p += 1, i += channels) {
    if (!blobs[p]) continue;
    lSum += lab(rgb[i], rgb[i + 1], rgb[i + 2])[0];
    lN += 1;
  }
  return {
    blobs,
    share: (area / coverSum) * 100,
    count,
    L: lN ? lSum / lN : null,
  };
}

/** Подсветка силуэта зелёным, оконных пятен — пурпурным (проверка правила глазами). */
async function writeMaskOverlay(file, rgb, channels, width, height, cover, blobs) {
  const out = Buffer.alloc(width * height * 3);
  for (let p = 0, i = 0; p < width * height; p += 1, i += channels) {
    const on = cover[p] > 0.5;
    for (let k = 0; k < 3; k += 1) {
      let v = rgb[i + k] * 0.6;
      if (on) v += k === 1 ? 110 : 0;
      if (blobs && blobs[p]) v += k === 1 ? -60 : 110;
      out[p * 3 + k] = Math.round(Math.min(255, Math.max(0, v)));
    }
  }
  await sharp(out, { raw: { width, height, channels: 3 } }).png().toFile(file);
}

/* ══════════════════════════════════ наши ══════════════════════════════════ */

/** Обвязку убираем из раскладки: сцена должна занимать кадр целиком. */
const HIDE_CHROME = `
  .v2app-hazard, .v2app-bar, .v2app-legend, .v2app-dock, .v2app-timeline,
  .v2app-search, .maplibregl-ctrl-top-right { display: none !important; }
  .v2app { grid-template-rows: minmax(0, 1fr) !important; }
  .v2app-stage { grid-row: 1 !important; }
`;

/**
 * Проходы рендера для масок — поверх уже смонтированной сцены, без единой правки
 * в app/: берём классы у существующих объектов (ShaderMaterial, BufferGeometry,
 * Mesh, Color), поэтому import("three") не нужен.
 *   · маска силуэта: стены = красный, крыши = зелёный, фон = чёрный;
 *   · маска окон: та же текстура окна в том же UV — значение ячейки в сером.
 */
function maskPassStartInPage() {
  const handle = window.__v2Scene3d;
  const { scene, camera, renderer, lod } = handle.debug;
  const st = (window.__inkAudit = {});
  // 1. Останавливаем цикл: следующий кадр он запросит через подменённый rAF.
  st.nativeRaf = window.requestAnimationFrame.bind(window);
  st.pending = [];
  window.requestAnimationFrame = (cb) => {
    st.pending.push(cb);
    return 0;
  };
  // 2. Меши домов — по общему объекту uniform'ов (материал заливки один на город).
  const meshes = [];
  scene.traverse((o) => {
    if (o.isMesh && o.material && o.material.uniforms && o.material.uniforms === lod) meshes.push(o);
  });
  if (!meshes.length) throw new Error("не нашёл меши домов по uniform'ам заливки");
  const Mesh = meshes[0].constructor;
  const BufferGeometry = meshes[0].geometry.constructor;
  const BufferAttribute = meshes[0].geometry.attributes.position.constructor;
  const ShaderMaterial = meshes[0].material.constructor;
  const Color = scene.background.constructor;

  const wall = [];
  const roof = [];
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position.array;
    const win = mesh.geometry.attributes.aWindow.array;
    const m = mesh.matrixWorld.elements;
    for (let i = 0; i < pos.length; i += 9) {
      // aWindow: 1 — стена, 0 — крыша, по вершинам одного треугольника.
      const isWall = win[i / 3] > 0.5;
      const target = isWall ? wall : roof;
      for (let v = 0; v < 9; v += 3) {
        const x = pos[i + v], y = pos[i + v + 1], z = pos[i + v + 2];
        target.push(
          m[0] * x + m[4] * y + m[8] * z + m[12],
          m[1] * x + m[5] * y + m[9] * z + m[13],
          m[2] * x + m[6] * y + m[10] * z + m[14],
        );
      }
    }
  }
  const geo = (arr) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(arr), 3));
    return g;
  };
  const VERT = "void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }";
  const flat = (r, g, b) =>
    new ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: `void main(){ gl_FragColor = vec4(${r},${g},${b},1.0); }`,
      depthTest: true,
      depthWrite: true,
      side: 2,
    });
  const redMesh = new Mesh(geo(wall), flat("1.0", "0.0", "0.0"));
  const greenMesh = new Mesh(geo(roof), flat("0.0", "1.0", "0.0"));
  const maskScene = new (scene.constructor)();
  maskScene.background = null;
  maskScene.add(redMesh, greenMesh);
  st.maskScene = maskScene;

  st.meshes = meshes;
  st.camera = camera;
  st.renderer = renderer;
  st.savedColor = renderer.getClearColor(new Color());
  st.savedAlpha = renderer.getClearAlpha();

  const grab = () => renderer.domElement.toDataURL("image/png");
  /**
   * Кадр ГОРОДА без UI-обвязки: чистый canvas (WebGL), без DOM-выносок.
   * Выноска рисуется DOM-элементом с переходом, её линия-поводок появляется
   * через несколько кадров — в двух прогонах ОДНОЙ сборки она попадает в кадр
   * по-разному (≈700 px). Для пиксельной сверки «до/после» нужен кадр, где
   * этого источника дрожания нет: город — это canvas.
   */
  renderer.render(scene, camera);
  const canvasUrl = grab();
  renderer.setClearColor(0x000000, 1);
  renderer.render(maskScene, camera);
  const maskUrl = grab();

  // Окна: проход по UV той же текстуры окна. Раньше маска окон выводилась из
  // отношения «кадр с окнами / кадр без окон» (проём = стена × ячейка). При
  // `?look=next` проём смешан к ink, отношение перестаёт быть ячейкой, и маска
  // расползается на кромки (замер давал «окна 26 % фасада» вместо 19–21).
  // Поэтому теперь значение ячейки берётся напрямую: белое поле стены = 1,
  // проём = 0,2196 — от цвета стены это не зависит, и «до/после» меряются одной
  // мерой. Никаких правок в app/: своя геометрия из уже собранных мешей сцены.
  const winPos = [];
  const winUv = [];
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position.array;
    const uv = mesh.geometry.attributes.uv.array;
    const win = mesh.geometry.attributes.aWindow.array;
    const m = mesh.matrixWorld.elements;
    for (let i = 0; i < pos.length; i += 9) {
      if (win[i / 3] <= 0.5) continue; // только стены: у крыш окна не рисуются
      for (let v = 0; v < 9; v += 3) {
        const x = pos[i + v], y = pos[i + v + 1], z = pos[i + v + 2];
        winPos.push(
          m[0] * x + m[4] * y + m[8] * z + m[12],
          m[1] * x + m[5] * y + m[9] * z + m[13],
          m[2] * x + m[6] * y + m[10] * z + m[14],
        );
        const k = (i + v) / 3;
        winUv.push(uv[k * 2], uv[k * 2 + 1]);
      }
    }
  }
  const winGeo = new BufferGeometry();
  winGeo.setAttribute("position", new BufferAttribute(new Float32Array(winPos), 3));
  winGeo.setAttribute("uv", new BufferAttribute(new Float32Array(winUv), 2));
  const winMaterial = new ShaderMaterial({
    uniforms: {
      uMap: lod.uMap,
      uWindowScale: lod.uWindowScale,
      uWindowStretch: lod.uWindowStretch,
    },
    // three в префиксе ShaderMaterial уже объявляет `attribute vec2 uv`:
    // повторное объявление = ошибка компиляции, и проход молча даёт чёрный кадр
    // (тогда ЛЮБОЙ пиксель стены считался бы проёмом — 97 % фасада).
    vertexShader:
      "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader:
      "uniform sampler2D uMap; uniform vec2 uWindowScale; uniform float uWindowStretch; varying vec2 vUv; void main(){ float c = texture2D(uMap, vUv * uWindowScale / uWindowStretch).r; gl_FragColor = vec4(vec3(c), 1.0); }",
    depthTest: true,
    depthWrite: true,
    side: 2,
  });
  const winMesh = new Mesh(winGeo, winMaterial);
  const cellScene = new (scene.constructor)();
  cellScene.background = null;
  cellScene.add(winMesh);
  renderer.render(cellScene, camera);
  const cellUrl = grab();
  renderer.render(maskScene, camera);
  return {
    maskUrl,
    cellUrl,
    canvasUrl,
    info: {
      meshes: meshes.length,
      wallTris: wall.length / 9,
      roofTris: roof.length / 9,
      windowPxEff: handle.snapshot().windowPxEff,
      windowMix: handle.snapshot().windowMix,
      heightMix: handle.snapshot().heightMix,
    },
  };
}

/** Вернуть сцену на место и запустить цикл рендера. */
function maskPassEndInPage() {
  const st = window.__inkAudit;
  const { scene } = window.__v2Scene3d.debug;
  st.renderer.setClearColor(st.savedColor, st.savedAlpha);
  st.renderer.render(scene, st.camera);
  window.requestAnimationFrame = st.nativeRaf;
  // Возвращаем цикл: он сам себя перезапросит в следующем кадре.
  for (const cb of st.pending) st.nativeRaf(cb);
  delete window.__inkAudit;
}

/** Кадры аудита. */
const FRAMES = [
  {
    name: "portrait-390x844-dpr2",
    width: 390,
    height: 844,
    dpr: 2,
    viewHeight: null,
    note: "дефолтный вид продукта · 390×844 DPR2",
  },
  {
    name: "landscape-1280x720-dpr1",
    width: 1280,
    height: 720,
    dpr: 1,
    viewHeight: null,
    note: "дефолтный вид · 1280×720 DPR1",
  },
];

/** Медиана по массиву чисел. */
function median(values) {
  const sorted = [...values].filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[sorted.length >> 1];
}

/** Кадр целиком (как считали раньше): доли бумаги/краски/ink без маски. */
function fullFrameMetrics({ rgb, channels, width, height }) {
  return measureInMask({ rgb, channels, width, height, cover: new Float32Array(width * height).fill(1) });
}

async function captureShots() {
  const { chromium } = await import("@playwright/test");
  if (!existsSync(join(DIST, "v2", "app", "index.html"))) {
    throw new Error("нет dist/v2/app — сначала `npx next build --webpack`");
  }
  mkdirSync(SHOTS, { recursive: true });
  const ROOT = join(WEB_ROOT, ".ink-audit");
  const SITE = join(ROOT, "puls-moskvy");
  rmSync(SITE, { recursive: true, force: true });
  mkdirSync(ROOT, { recursive: true });
  try {
    symlinkSync(DIST, SITE, "junction");
  } catch {
    cpSync(DIST, SITE, { recursive: true });
  }
  const BASE = `http://127.0.0.1:${PORT}/puls-moskvy/`;
  const server = spawn(process.execPath, [join(WEB_ROOT, "scripts", "serve-test.mjs"), ROOT, String(PORT)], {
    cwd: WEB_ROOT,
    stdio: "ignore",
  });
  const frames = [];
  let browser;
  try {
    for (let i = 0; i < 60; i += 1) {
      try {
        if ((await fetch(BASE)).ok) break;
      } catch { /* сервер стартует */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    // Headed, не headless: кадр снимается реальным GPU-конвейером.
    browser = await chromium.launch({
      headless: false,
      args: ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"],
    });

    const captureOne = async (frame) => {
      const context = await browser.newContext({
        viewport: { width: frame.width, height: frame.height },
        deviceScaleFactor: frame.dpr,
      });
      const page = await context.newPage();
      await page.goto(`${BASE}v2/app/?scene=3d&t=13:00${QUERY ? `&${QUERY}` : ""}`, { waitUntil: "load" });
      await page.waitForFunction(() => Boolean(window.__v2Scene3d?.ready), { timeout: 120_000 });
      await page.evaluate(() => window.__v2Scene3d.waitForStream(180_000));
      await page.waitForFunction(() => {
        const s = window.__v2Scene3d.snapshot();
        return Number(s.buildings) > 0 && Number(s.tiles) > 0;
      }, { timeout: 120_000 });
      await page.waitForFunction(() => window.__v2Scene3d.currentView().settled === true, { timeout: 30_000 });
      if (frame.viewHeight) {
        await page.evaluate((h) => window.__v2Scene3d.setView(null, h), frame.viewHeight);
        await page.waitForFunction(() => window.__v2Scene3d.currentView().settled === true, { timeout: 30_000 });
        await page.evaluate(() => window.__v2Scene3d.waitForStream(120_000));
      }
      await page.waitForTimeout(1200);

      // 1. Кадр продукта целиком (с обвязкой) — «как считали раньше».
      await page.screenshot({ path: join(SHOTS, `${frame.name}-full.png`) });
      // 2. Кадр только сцены: канвас на весь кадр.
      await page.addStyleTag({ content: HIDE_CHROME });
      await page.waitForTimeout(900);
      await page.screenshot({ path: join(SHOTS, `${frame.name}-scene.png`) });

      // 3. Маски: силуэт домов и окна — временные проходы в той же камере.
      const { maskUrl, cellUrl, canvasUrl, info } = await page.evaluate(maskPassStartInPage);
      const svg = (url) => Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
      writeFileSync(join(SHOTS, `${frame.name}-mask.png`), svg(maskUrl));
      writeFileSync(join(SHOTS, `${frame.name}-cell.png`), svg(cellUrl));
      // Кадр canvas: город без DOM-выносок — эталон для сверки «до/после».
      writeFileSync(join(SHOTS, `${frame.name}-canvas.png`), svg(canvasUrl));
      await page.evaluate(maskPassEndInPage);
      await page.waitForTimeout(500);

      const stats = await page.evaluate(() => {
        const s = window.__v2Scene3d.snapshot();
        const v = window.__v2Scene3d.currentView();
        return {
          viewHeight: Math.round(v.height),
          heightMix: s.heightMix,
          windowMix: s.windowMix,
          windowPxEff: s.windowPxEff,
          buildings: s.buildings,
          tiles: s.tiles,
          dpr: window.devicePixelRatio,
        };
      });
      await context.close();
      return { ...frame, ...info, stats, sceneFile: `${frame.name}-scene.png` };
    };

    for (const frame of FRAMES) {
      frames.push(await captureOne(frame));
      console.log(`снят ${frame.name}`);
    }

    // 4. Кадр «в масштабе референса r01» (крупный квартал): высоту подбираем по
    // числу, а не на глаз — по медианной ширине светлого пятна.
    const target = store.refScaleClose ?? null;
    const landscape = frames.find((f) => f.name === "landscape-1280x720-dpr1");
    const scaleDefault = await analyzeFrame(landscape);
    landscape.scale = scaleDefault.scale;
    const measured = scaleDefault.scale.medianWidthShare;
    let height = null;
    if (target && measured) {
      height = Math.round((landscape.stats.viewHeight * measured) / target);
      height = Math.max(250, Math.min(1600, height));
    }
    if (height) {
      // Фиксация камеры квартала: при `?look=next` штрих и ink меняют метрику
      // «светлое пятно», по которой подбирается высота, и кадр «до/после»
      // оказался бы с разной камерой. AUDIT_BLOCK_HEIGHT держит её одной.
      const pinned = Number(process.env.AUDIT_BLOCK_HEIGHT ?? 0);
      const pinnedNote = pinned > 0 ? ` (камера зафиксирована AUDIT_BLOCK_HEIGHT=${pinned})` : "";
      let closeFrame = {
        name: "block-1280x720-dpr1",
        width: 1280,
        height: 720,
        dpr: 1,
        viewHeight: pinned > 0 ? pinned : height,
        note: `масштаб r01 · 1280×720 DPR1 · высота кадра ${pinned > 0 ? pinned : height} м${pinnedNote}`,
        why: `светлое пятно при ${landscape.stats.viewHeight} м = ${measured.toFixed(2)} % ширины кадра, у r01 ${target.toFixed(2)} % ⇒ ${landscape.stats.viewHeight} × ${measured.toFixed(2)} / ${target.toFixed(2)} = ${height} м`,
      };
      let captured = await captureOne(closeFrame);
      // Масштаб не строго линеен (меняется состав кадра) — уточняем второй раз,
      // если промах больше 12 % (и если высота не зафиксирована руками).
      const got = pinned > 0 ? null : (await analyzeFrame(captured)).scale.medianWidthShare;
      if (got && Math.abs(got / target - 1) > 0.12) {
        const refined = Math.round(height * (got / target));
        closeFrame = {
          ...closeFrame,
          viewHeight: refined,
          note: `масштаб r01 · 1280×720 DPR1 · высота кадра ${refined} м`,
          why:
            `светлое пятно при ${landscape.stats.viewHeight} м = ${measured.toFixed(2)} % ширины кадра, у r01 ${target.toFixed(2)} %; ` +
            `первая проба ${height} м дала ${got.toFixed(2)} % ⇒ уточнение ${height} × ${got.toFixed(2)} / ${target.toFixed(2)} = ${refined} м`,
        };
        captured = await captureOne(closeFrame);
      }
      frames.push(captured);
      console.log(`снят ${closeFrame.name} (высота ${closeFrame.viewHeight} м)`);
    }
    return frames;
  } finally {
    if (browser) await browser.close();
    server.kill();
    rmSync(ROOT, { recursive: true, force: true });
  }
}

/** Разбор одного нашего кадра: метрики внутри силуэта домов + масштаб. */
async function analyzeFrame(frame) {
  const scene = await readRgb(join(SHOTS, frame.sceneFile));
  const full = await readRgb(join(SHOTS, `${frame.name}-full.png`));
  const mask = await readRgb(join(SHOTS, `${frame.name}-mask.png`));
  // Значение ячейки окна (1 — поле стены, 0,2196 — проём) из отдельного прохода.
  const cell = await readRgb(join(SHOTS, `${frame.name}-cell.png`));
  const { width, height } = scene;
  if (mask.width !== width || mask.height !== height) {
    throw new Error(`маска ${mask.width}×${mask.height} не совпала с кадром ${width}×${height}`);
  }
  const cover = new Float32Array(width * height);
  const wallCover = new Float32Array(width * height);
  const windowCover = new Float32Array(width * height);
  for (let p = 0; p < width * height; p += 1) {
    const i = p * 3;
    const r = mask.rgb[i] / 255;
    const g = mask.rgb[i + 1] / 255;
    cover[p] = Math.min(1, r + g);
    wallCover[p] = r;
    // Окно = проём текстуры: значение ячейки 0,2196 в проёме и 1 на поле стены,
    // поэтому «доля проёма» = (1 − ячейка) / 0,78. Маска от цвета стены и от
    // ?look=next не зависит — это важно для сравнения «до/после».
    if (r > 0.5) {
      const value = cell.rgb[i] / 255;
      windowCover[p] = Math.max(0, Math.min(1, (1 - value) / 0.78));
    }
  }
  const inside = measureInMask({ ...scene, cover, wallCover, windowCover });
  const scale = textureProxy({ ...scene, cover });
  const shape = inkShape({ ...scene, cover });
  const whole = fullFrameMetrics(full);
  // «Плита» у нас — весь кадр сцены (дома + земля + дороги): та же единица, что
  // плита референса (подложку и обвязку с обеих сторон уже вычли).
  const plate = fullFrameMetrics(scene);
  return {
    ...frame,
    silhouetteShare: (cover.reduce((s, v) => s + v, 0) / (width * height)) * 100,
    inside,
    plate,
    scale,
    inkThin: shape.thin,
    inkThick: shape.thick,
    full: whole,
  };
}

/* ══════════════════════════════════ отчёт ═════════════════════════════════ */

const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? "—" : Number(v).toFixed(d));
const pp = (v) => (v > 0 ? `+${fmt(v)}` : fmt(v));

/** Совокупность референсов: мин / медиана / макс по метрике. */
function spread(rows, pick) {
  const values = rows.map(pick).filter((v) => v !== null && v !== undefined && Number.isFinite(v));
  if (!values.length) return { min: null, med: null, max: null, n: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    min: sorted[0],
    med: sorted[sorted.length >> 1],
    max: sorted[sorted.length - 1],
    n: sorted.length,
  };
}

async function writeReport(store) {
  const refs = store.refs ?? [];
  const frames = store.frames ?? [];
  if (!refs.length || !frames.length) throw new Error("нет данных: сначала `refs` и `shots`");

  // Референсы для галереи — PNG-копии (сервер отдаёт только известные MIME).
  mkdirSync(join(SHOTS, "refs"), { recursive: true });
  for (const ref of refs) {
    const out = join(SHOTS, "refs", ref.file.replace(/\.[a-z]+$/i, ".png"));
    if (!existsSync(out)) {
      await sharp(join(REFS, ref.file)).resize({ width: 900 }).png({ quality: 90 }).toFile(out);
    }
  }

  const dayRefs = refs.filter((r) => r.file !== "r06.jpg" && r.file !== "r07.jpg");
  const rows = [
    {
      key: "paper",
      label: "бумага (L* ≥ 80, нейтральная)",
      hint: "стены/крыши без краски",
      ours: (f) => f.inside.paper,
      ref: (r) => r.paper,
    },
    {
      key: "paint",
      label: "краска (C* ≥ 20)",
      hint: "площадь насыщенных пикселей",
      ours: (f) => f.inside.paint,
      ref: (r) => r.paint,
    },
    {
      key: "clusters",
      label: "кластеров краски ≥ 0,8 %",
      hint: "ΔE < 6 внутри кластера",
      ours: (f) => f.inside.clusters,
      ref: (r) => r.clusters,
      digits: 0,
    },
    {
      key: "ink",
      label: "ink (L* < 35, нейтральный)",
      hint: "контур + проёмы + плашки",
      ours: (f) => f.inside.ink,
      ref: (r) => r.ink,
    },
    {
      key: "inkThin",
      label: "— из него тонкий штрих (≤ 2 px)",
      hint: "контуры домов, линии",
      ours: (f) => f.inkThin,
      ref: (r) => r.inkThin,
    },
    {
      key: "inkThick",
      label: "— площадной ink (> 2 px)",
      hint: "проёмы, плита, плашки",
      ours: (f) => f.inkThick,
      ref: (r) => r.inkThick,
    },
    {
      key: "windowsFace",
      label: "окна, % фасада",
      hint: "у нас — точная маска из текстуры",
      ours: (f) => f.inside.windowShareOfWall,
      ref: () => null,
      digits: 1,
    },
    {
      key: "windows",
      label: "окна/пятна, % силуэта *",
      hint: "у нас — все проёмы текстуры, у референса — только изолированные пятна (нижняя оценка)",
      ours: (f) => f.inside.windowShare,
      ref: (r) => r.windowBlobShare,
    },
    {
      key: "windowL",
      label: "L* проёма (светлота окон)",
      hint: "у нас — проёмы текстуры; у референса — найденные пятна",
      ours: (f) => f.inside.windowL,
      ref: (r) => r.windowBlobL,
    },
    {
      key: "mid",
      label: "нейтральная середина (35 ≤ L* < 80)",
      hint: "тени, серая плита, блики",
      ours: (f) => f.inside.neutralMid,
      ref: (r) => r.neutralMid,
    },
  ];

  const tabs = frames.map((f) => `${fmt(f.stats?.viewHeight ?? 0, 0)} м`);

  const mainRows = rows
    .map((row) => {
      const refSpread = spread(refs, row.ref);
      const refDay = spread(dayRefs, row.ref);
      const oursCells = frames
        .map((f) => {
          const v = row.ours(f);
          const diff = v !== null && refDay.med !== null ? v - refDay.med : null;
          return `<td>${fmt(v, row.digits ?? 1)}${diff === null ? "" : ` <span class="d">(${pp(diff)})</span>`}</td>`;
        })
        .join("");
      return `<tr>
      <th>${row.label}<span class="hintline">${row.hint}</span></th>
      ${oursCells}
      <td class="ref">${fmt(refSpread.min, row.digits ?? 1)} … <b>${fmt(refSpread.med, row.digits ?? 1)}</b> … ${fmt(refSpread.max, row.digits ?? 1)}</td>
      <td class="ref">${fmt(refDay.min, row.digits ?? 1)} … <b>${fmt(refDay.med, row.digits ?? 1)}</b> … ${fmt(refDay.max, row.digits ?? 1)}</td>
    </tr>`;
    })
    .join("");

  // Гистограмма L* — 10 корзин, у нас 3 кадра, у референсов медиана по 16.
  const histRef = Array.from({ length: 10 }, (_, i) =>
    spread(refs, (r) => r.histogram?.[i] ?? null),
  );
  const histRefDay = Array.from({ length: 10 }, (_, i) =>
    spread(dayRefs, (r) => r.histogram?.[i] ?? null),
  );
  const histMax = Math.max(
    ...frames.flatMap((f) => f.inside.histogram),
    ...histRef.map((h) => h.med ?? 0),
  );
  const bar = (value, cls) =>
    `<span class="bar ${cls}" style="width:${Math.max(0, (value / histMax) * 100).toFixed(1)}%"></span>`;
  const histRows = Array.from({ length: 10 }, (_, i) => {
    const cells = frames.map((f) => `<td>${fmt(f.inside.histogram[i])} ${bar(f.inside.histogram[i], "ours")}</td>`).join("");
    return `<tr><th>${i * 10}…${i * 10 + 10}</th>${cells}<td>${fmt(histRef[i].min)} / <b>${fmt(histRef[i].med)}</b> / ${fmt(histRef[i].max)}</td></tr>`;
  }).join("");

  // Что было в прошлом замере: кадр целиком (с обвязкой) против силуэта.
  const artifactRows = frames
    .map(
      (f) => `<tr>
    <th>${f.name}<span class="hintline">${f.note}${f.why ? ` · ${f.why}` : ""}</span></th>
    <td>${fmt(f.full.paper)} / ${fmt(f.full.paint)} / <b>${fmt(f.full.ink)}</b></td>
    <td>${fmt(f.plate.paper)} / ${fmt(f.plate.paint)} / <b>${fmt(f.plate.ink)}</b></td>
    <td>${fmt(f.inside.paper)} / ${fmt(f.inside.paint)} / <b>${fmt(f.inside.ink)}</b></td>
    <td>${pp(f.full.ink - f.inside.ink)} пп</td>
  </tr>`,
    )
    .join("");

  const refSpreadInk = spread(refs, (r) => r.ink);
  const refSpreadPaper = spread(refs, (r) => r.paper);
  const refSpreadPaint = spread(refs, (r) => r.paint);
  const dayInk = spread(dayRefs, (r) => r.ink);
  const dayPaper = spread(dayRefs, (r) => r.paper);
  const dayPaint = spread(dayRefs, (r) => r.paint);
  const dayThin = spread(dayRefs, (r) => r.inkThin);
  const dayThick = spread(dayRefs, (r) => r.inkThick);
  const dayBlobs = spread(dayRefs, (r) => r.windowBlobShare);
  const oursInk = frames.map((f) => f.inside.ink);
  const inkGap = Math.max(...oursInk) - dayInk.med;

  const card = (frame, ref) => `<figure>
  <div class="pair">
    <div class="side">
      <img src="${frame.sceneFile}" alt="${frame.name}">
      <div class="cap"><b>наше</b> · ${frame.name}<br>${frame.note}</div>
    </div>
    <div class="side">
      <img src="refs/${ref.file.replace(/\.[a-z]+$/i, ".png")}" alt="${ref.file}">
      <div class="cap"><b>референс</b> · ${ref.file}</div>
    </div>
  </div>
  <table class="mini">
    <thead><tr><th>внутри силуэта</th><th>наше</th><th>${ref.file}</th><th>разница</th></tr></thead>
    <tbody>
      <tr><td>бумага</td><td>${fmt(frame.inside.paper)} %</td><td>${fmt(ref.paper)} %</td><td>${pp(frame.inside.paper - ref.paper)} пп</td></tr>
      <tr><td>краска</td><td>${fmt(frame.inside.paint)} %</td><td>${fmt(ref.paint)} %</td><td>${pp(frame.inside.paint - ref.paint)} пп</td></tr>
      <tr><td>ink</td><td>${fmt(frame.inside.ink)} %</td><td>${fmt(ref.ink)} %</td><td>${pp(frame.inside.ink - ref.ink)} пп</td></tr>
      <tr><td>окна, % силуэта</td><td>${fmt(frame.inside.windowShare)} %</td><td>${fmt(ref.windowBlobShare)} %</td><td>${pp(frame.inside.windowShare - ref.windowBlobShare)} пп</td></tr>
    </tbody>
  </table>
</figure>`;

  const pairs = [
    [frames[2] ?? frames[1], refs.find((r) => r.file === "r01.jpg")],
    [frames[1] ?? frames[0], refs.find((r) => r.file === "r15.jpg")],
    [frames[0], refs.find((r) => r.file === "r03.jpg")],
  ].filter(([f, r]) => f && r);

  const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ink-audit · внутри силуэта · Пульс Москвы</title>
<style>
  :root { --paper:#F2F1EC; --ink:#0B0B0C; --rule:#c9c5ba; --muted:#3d3b36; --accent:#2b4560; }
  * { box-sizing:border-box; }
  body { margin:0; padding:28px 16px 80px; background:var(--paper); color:var(--ink);
         font:14px/1.5 ui-sans-serif, system-ui, "Segoe UI", -apple-system, sans-serif; }
  .wrap { max-width:1180px; margin:0 auto; }
  h1 { font-size:23px; margin:0 0 6px; }
  h2 { font-size:17px; margin:38px 0 6px; }
  p.hint { margin:0 0 10px; max-width:900px; color:var(--muted); }
  table { border-collapse:collapse; width:100%; font-size:12.5px; margin:8px 0 0; }
  th, td { border-bottom:1px solid var(--rule); padding:6px 8px 6px 0; text-align:left; vertical-align:top; }
  thead th { font-weight:600; }
  th { font-weight:600; white-space:normal; }
  td { white-space:nowrap; font-variant-numeric:tabular-nums; }
  .ref { color:var(--muted); }
  .d { color:#8a2b2b; font-size:11.5px; }
  .hintline { display:block; font-weight:400; color:var(--muted); font-size:11.5px; white-space:normal; }
  .bar { display:inline-block; height:8px; background:var(--ink); vertical-align:middle; margin-left:6px; }
  .bar.ours { background:var(--accent); }
  .pair { display:grid; grid-template-columns:1fr 1fr; gap:10px; align-items:start; }
  .pair img { width:100%; display:block; border:1px solid var(--rule); max-height:340px; object-fit:contain; background:#e6e3db; }
  .cap { font-size:12px; color:var(--muted); margin-top:6px; }
  figure { margin:0; }
  .grid { display:grid; gap:26px; }
  table.mini td, table.mini th { padding:4px 8px 4px 0; font-size:12px; }
  .note { border-left:3px solid var(--ink); padding:8px 12px; margin:14px 0; background:#eae7df; }
  .two { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
  .two img { width:100%; border:1px solid var(--rule); }
  code { font-size:12px; }
  ul { margin:6px 0 0; padding-left:20px; }
  li { margin-bottom:4px; }
</style>
</head>
<body><div class="wrap">
<h1>Ink-audit: что внутри силуэта города</h1>
<p class="hint">Слева наши кадры, справа референсы; все числа — только внутри силуэта. У нас силуэт = пиксели домов, снятые отдельным проходом рендера по той же камере (стены/крыши из геометрии сцены), у референса — внутренность плиты диорамы без листа-подложки и без обода. Обвязка (HUD, чёрные плашки, таймлайн) из кадра убрана: она не город.</p>
<p class="hint">Пороги одинаковые для обеих сторон: бумага — нейтральный (C* ≤ 12) со L* ≥ 80; ink — нейтральный с L* &lt; 35; краска — C* ≥ 20, кластеры склеены при ΔE &lt; 6 и считаются от 0,8 % площади силуэта. Площадь считается с весами по сглаженным кромкам маски.</p>

<h2>Таблица 1. Метрики внутри силуэта: наше (3 кадра) против референсов (16)</h2>
<p class="hint">В скобках у наших чисел — разница с медианой референсов в процентных пунктах. Референсы даны как мин … <b>медиана</b> … макс: слева все 16, справа только дневные (без r06 «ночь» и r07 «закат»), потому что наши кадры сняты в 13:00.</p>
<table>
  <thead><tr>
    <th>метрика внутри силуэта</th>
    ${frames.map((f, i) => `<th>наше<br><span class="hintline">${f.name}<br>высота кадра ${tabs[i]}</span></th>`).join("")}
    <th>референсы 16<br><span class="hintline">мин / медиана / макс</span></th>
    <th>дневные 14<br><span class="hintline">мин / медиана / макс</span></th>
  </tr></thead>
  <tbody>${mainRows}</tbody>
</table>

<h2>Таблица 2. Распределение по L* (10 корзин), % площади силуэта</h2>
<p class="hint">Слева наши кадры (синие полосы), справа референсы: мин / <b>медиана</b> / макс. Видно, где у нас «светлее/темнее» и где провал середины.</p>
<table>
  <thead><tr><th>L*</th>${frames.map((f) => `<th>${f.name.split("-")[0]}</th>`).join("")}<th>референсы 16</th></tr></thead>
  <tbody>${histRows}</tbody>
</table>

<h2>Таблица 3. Почему прошлый замер обманул: три рамки одного кадра</h2>
<p class="hint">«Кадр целиком» — как считали раньше (скриншот продукта со всей обвязкой): чёрные полосы HUD и таймлайна — это ink, они не имеют отношения к городу. «Плита» — весь кадр сцены без обвязки (дома + земля + дороги): та же единица, что плита референса. «Силуэт» — только дома. Числа: бумага / краска / <b>ink</b>.</p>
<table>
  <thead><tr><th>кадр</th><th>кадр целиком (с обвязкой)</th><th>плита (сцена без обвязки)</th><th>силуэт (только дома)</th><th>обвязка добавила ink</th></tr></thead>
  <tbody>${artifactRows}</tbody>
</table>
<div class="note"><b>Ответ числами.</b> В кадре целиком ink у нас ${fmt(Math.min(...frames.map((f) => f.full.ink)))}–${fmt(Math.max(...frames.map((f) => f.full.ink)))} % — это и есть та цифра «29,8 %» из прошлого замера. Внутри силуэта домов ink <b>${fmt(Math.min(...oursInk))}–${fmt(Math.max(...oursInk))} %</b>, у дневных референсов внутри плиты ${fmt(dayInk.min)}–${fmt(dayInk.max)} % (медиана <b>${fmt(dayInk.med)}</b>). Разрыв не «у нас больше ink», а наоборот: даже самый «чернильный» из наших кадров на ${fmt(Math.abs(inkGap))} пп <b>меньше</b> медианы референсов. Прошлые 29,8 % — это обвязка продукта (чёрный hazard-бар, таймлайн, док) и лист-подложка в кадре референса, а не рендер домов.</div>
<p class="hint">* Строка «окна/пятна» — разные определения: у нас это точная маска проёмов из текстуры (все окна на всех стенах), у референса — только мелкие изолированные тёмные пятна в светлом окружении, поэтому у референса это нижняя оценка, а не та же величина. Сопоставимая цифра — «окна, % фасада» у нас и доля окон от фасада у r01 (${fmt(spread(refs.filter((r) => r.file === "r01.jpg"), (r) => r.windowBlobShare).med)} % плиты при фасадах ~ 40 % плиты ≈ 15 % фасада).</p>

<h2>Пары кадров</h2>
<div class="grid">${pairs.map(([f, r]) => card(f, r)).join("")}</div>

<h2>Как считаны силуэты (проверка глазами)</h2>
<p class="hint">Слева маска наших домов: красный — стены, зелёный — крыши, чёрное — не город (земля, дороги, небо кадра). Справа силуэт референса r01: зелёным — плита без обода и листа, пурпурным — найденные «оконные пятна» (мелкие тёмные пятна в светлом окружении).</p>
<div class="two">
  <div>
    <img src="landscape-1280x720-dpr1-mask.png" alt="маска наших домов">
    <div class="cap">наша маска: стены + крыши из геометрии сцены, один проход рендера той же камерой</div>
  </div>
  <div>
    <img src="refs/r01-mask.png" alt="силуэт референса">
    <div class="cap">референс: подложка листа и обод плиты вычтены; пурпурным — оконные пятна</div>
  </div>
</div>

<h2>Масштаб: почему «разный зум» здесь не отговорка</h2>
<p class="hint">Масштаб штриха — медианная ширина светлого пятна (крыша/стена без ink) в % ширины кадра; одна и та же мера на обеих сторонах. По референсам: r01 ${fmt(refs.find((r) => r.file === "r01.jpg")?.scale?.medianWidthShare, 2)} %, r15 ${fmt(refs.find((r) => r.file === "r15.jpg")?.scale?.medianWidthShare, 2)} %, r03 ${fmt(refs.find((r) => r.file === "r03.jpg")?.scale?.medianWidthShare, 2)} %, медиана по 16 — ${fmt(store.refScaleTarget, 2)} %.</p>
<p class="hint">Наш дефолтный вид (высота кадра ${fmt(frames[1]?.stats?.viewHeight, 0)} м) даёт ${fmt(frames[1]?.scale?.medianWidthShare, 2)} % — это масштаб r15/r03, то есть кадр продукта уже стоит в масштабе городских референсов, и разница в числах не от зума. Кадр «квартал» снят на высоте ${fmt(frames[2]?.stats?.viewHeight, 0)} м: высота подобрана так, чтобы пятно совпало с r01 — ${fmt(frames[2]?.scale?.medianWidthShare, 2)} % против ${fmt(store.refScaleClose, 2)} % (почему именно такая высота: ${frames[2]?.why ?? "—"}).</p>

<h2>Что из этого следует</h2>
<ul>
  <li><b>Краски слишком много.</b> Краска занимает ${fmt(Math.min(...frames.map((f) => f.inside.paint)))}–${fmt(Math.max(...frames.map((f) => f.inside.paint)))} % силуэта против ${fmt(dayPaint.min)}–${fmt(dayPaint.max)} % у дневных референсов (медиана ${fmt(dayPaint.med)} %): в 2–3 раза больше площади города под заливкой. На крупном плане (кадр «квартал», ${fmt(frames[2]?.stats?.viewHeight, 0)} м) доля краски доходит до ${fmt(frames[2]?.inside.paint)} % — потому что палитры D/E кладут краску на КРЫШУ, а при нашем почти вертикальном взгляде крыша и есть основной видимый материал.</li>
  <li><b>ink у нас не больше, а меньше — и он тоньше.</b> ink ${fmt(Math.min(...oursInk))}–${fmt(Math.max(...oursInk))} % против медианы ${fmt(dayInk.med)} %; тонкого штриха ${fmt(spread(frames, (f) => f.inkThin).min)}–${fmt(spread(frames, (f) => f.inkThin).max)} % (медиана ${fmt(spread(frames, (f) => f.inkThin).med)}) против ${fmt(dayThin.med)} % у референсов, площадного ink ${fmt(spread(frames, (f) => f.inkThick).med)} % против ${fmt(dayThick.med)} %. Чем ближе камера, тем хуже: на ${fmt(frames[2]?.stats?.viewHeight, 0)} м ink падает до ${fmt(frames[2]?.inside.ink)} %, потому что контур — 1 CSS px и с ростом домов он занимает всё меньшую долю. У r01 при том же масштабе ${fmt(refs.find((r) => r.file === "r01.jpg")?.ink)} %.</li>
  <li><b>Бумага светлее и «чище».</b> Бумага ${fmt(Math.min(...frames.map((f) => f.inside.paper)))}–${fmt(Math.max(...frames.map((f) => f.inside.paper)))} % против медианы ${fmt(dayPaper.med)} %; в гистограмме L* у нас ${fmt(frames[1]?.inside.histogram[9])} % в корзине 90–100 (у дневных референсов ${fmt(histRefDay[9].med)} %) и ${fmt(frames[1]?.inside.histogram[7])} % в 70–80 (${fmt(histRefDay[7].med)} %): лист почти белый, средней светлоты (тени на стене, серая плита, блики) почти нет.</li>
  <li><b>Окна не в дефиците по площади, но в дефиците по черноте.</b> Окна занимают ${fmt(frames[0]?.inside.windowShareOfWall)}–${fmt(frames[2]?.inside.windowShareOfWall)} % фасада, но их светлота L* = ${fmt(frames[1]?.inside.windowL, 0)} (у пятен на референсах ${fmt(spread(refs, (r) => r.windowBlobL).min, 0)}–${fmt(spread(refs, (r) => r.windowBlobL).max, 0)}, медиана ${fmt(spread(refs, (r) => r.windowBlobL).med, 0)}). В шейдере проём — это цвет стены × 0,22, поэтому на бумажной стене (#EDEAE4) проём выходит L* ≈ 50: серая сетка, а не ink. В ink (L* &lt; 35) попадают только окна на тёмных стенах. <b>Если бы проём был ink-тёмным, ink вырос бы до ${fmt(Math.min(...frames.map((f) => f.inside.ink + f.inside.windowShare)))}–${fmt(Math.max(...frames.map((f) => f.inside.ink + f.inside.windowShare)))} % — это уже диапазон дневных референсов (${fmt(dayInk.min)}–${fmt(dayInk.max)} %).</b></li>
  <li><b>Фасадов в кадре мало.</b> Стены — ${fmt(frames[1]?.inside.wallShare)} % силуэта, остальное крыши: при почти вертикальном взгляде краска и окна живут на крыше, а ink на референсах — на фасадах, которых у нас почти не видно.</li>
</ul>

<h2>Чего в замере нет (не проверено)</h2>
<ul>
  <li>Обод плиты на референсах вычтен (медиана ${fmt(spread(refs, (r) => r.plates?.[0]?.rim).med, 0)} px по кромке): он относится к паспарту диорамы, а не к городу. Сколько ink он добавил бы, если считать его городом, — не мерили.</li>
  <li>«Оконные пятна» на референсе — прокси, не маска: оконная сетка там нарисована линиями, и часть окон сливается с обводкой стен, поэтому цифра занижена.</li>
  <li>Ночь (r06, r07) из сравнения исключена по свету, но в колонке «16» она есть и расширяет диапазон.</li>
  <li>Рамка кадра у референсов шире наших (1600 px против 1280), поэтому 1 px линии у нас относительно толще; на выводы это влияет в пользу «у нас штрих толще», а он всё равно тоньше.</li>
</ul>

<h2>Как повторить</h2>
<p class="hint"><code>node scripts/ink-audit.mjs refs</code> — разбор референсов и маски; <code>node scripts/ink-audit.mjs shots</code> — наши кадры (headed Chromium) и маски; <code>node scripts/ink-audit.mjs report</code> — эта страница и <code>metrics.json</code>. Кадры и маски — в <code>web/shots/ink-audit/</code>.</p>
</div></body></html>`;

  writeFileSync(join(SHOTS, "gallery.html"), html, "utf8");
  console.log(`\n${join(SHOTS, "gallery.html")}`);
  console.log(`ink внутри силуэта: наше ${fmt(Math.min(...oursInk))}–${fmt(Math.max(...oursInk))} % · референсы ${fmt(refSpreadInk.min)}–${fmt(refSpreadInk.max)} % (медиана ${fmt(refSpreadInk.med)})`);
}

/* ══════════════════════════════════ CLI ═══════════════════════════════════ */

const store = existsSync(METRICS) ? JSON.parse(readFileSync(METRICS, "utf8")) : {};

if (MODE === "refs" || MODE === "all" || MODE === "report") {
  if (MODE !== "report") {
    store.refs = await analyzeRefs();
    store.refScaleTarget = median(store.refs.map((r) => r.scale?.medianWidthShare ?? null));
    store.refScaleClose = store.refs.find((r) => r.file === "r01.jpg")?.scale?.medianWidthShare ?? null;
    writeFileSync(METRICS, JSON.stringify(store, null, 2), "utf8");
    console.log(`\nреференсов: ${store.refs.length} → ${join(SHOTS, "refs")}`);
    console.log(`цель масштаба (медиана светлого пятна по референсам): ${store.refScaleTarget?.toFixed(2)} % ширины кадра`);
  }
}
if (MODE === "shots" || MODE === "all") {
  const frames = await captureShots();
  store.frames = [];
  for (const frame of frames) store.frames.push(await analyzeFrame(frame));
  writeFileSync(METRICS, JSON.stringify(store, null, 2), "utf8");
  for (const f of store.frames) {
    console.log(
      `${f.name}: силуэт ${f.silhouetteShare.toFixed(1)} % кадра · бумага ${f.inside.paper.toFixed(1)} · ` +
      `краска ${f.inside.paint.toFixed(1)} (${f.inside.clusters} кл.) · ink ${f.inside.ink.toFixed(1)} · ` +
      `окна ${f.inside.windowShareOfWall === null ? "—" : f.inside.windowShareOfWall.toFixed(1)} % фасада`,
    );
  }
}
if (MODE === "report" || MODE === "all") {
  await writeReport(store);
}

