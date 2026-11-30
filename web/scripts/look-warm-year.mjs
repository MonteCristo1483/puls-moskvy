#!/usr/bin/env node
// Год постройки в окне камеры продукта: сколько домов и площади застройки
// попадает в каждую из 4 эпох `?look=next`, и сколько домов года не несут.
//
// Зачем: в `?look=next` цвет на крыше кодирует эпоху, поэтому доля краски в
// силуэте — это доля площади крыш домов С ГОДОМ (дома без года остаются
// бумагой). Считаем по тому же архиву и тому же разбору MVT, что и сцена
// (`tiles.ts`), и по тому же окну 900×650 м около камеры 760 м, что в
// `look-next-threshold.mjs`: иначе «12–20 % силуэта» превращается в подбор.
//
// Запуск (из `web/`): node scripts/look-warm-year.mjs
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PORT = Number(process.env.DATA_PORT ?? 4197);
const BASE = `http://127.0.0.1:${PORT}`;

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

const ZOOM = 14;
const TILE_EXTENT = 16384;
const MIN_AREA = 20;

/** Окно камеры продукта: 760 м по высоте, 1280×720 → 1351 м по ширине. */
const VIEW = { cx: 325, cz: 240, h: 760 };
const SPAN_X = 900;
const SPAN_Z = 650;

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

/**
 * Эпохи: АБСОЛЮТНЫЕ пороги по году, а не квинтили — иначе обновление архива
 * переписало бы легенду. Границы 1917 / 1956 / 1992 покрывают ось без дыр:
 * сумма четырёх классов + «года нет» = 100 %.
 */
const EPOCHS = [
  { key: "old", label: "до 1917", test: (y) => y < 1917 },
  { key: "early", label: "1917–1955", test: (y) => y < 1956 },
  { key: "soviet", label: "1956–1991", test: (y) => y < 1992 },
  { key: "new", label: "1992 и новее", test: () => true },
];
const epochOf = (year) => {
  if (year === null || !Number.isFinite(year)) return null;
  return EPOCHS.findIndex((e) => e.test(year));
};

const server = spawn(process.execPath, [join(WEB_ROOT, "scripts", "serve-test.mjs"), join(WEB_ROOT, "public"), String(PORT)], {
  cwd: WEB_ROOT,
  stdio: "ignore",
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  let ready = false;
  for (let i = 0; i < 60 && !ready; i += 1) {
    try {
      const r = await fetch(`${BASE}/data/buildings.pmtiles`, { method: "HEAD" });
      ready = r.ok;
    } catch {
      await sleep(200);
    }
  }
  if (!ready) throw new Error("сервер данных не поднялся");

  const archive = new PMTiles(`${BASE}/data/buildings.pmtiles`);
  const header = await archive.getHeader();

  const tx0 = Math.floor(tileXForLon(lonAt(VIEW.cx - SPAN_X), ZOOM));
  const tx1 = Math.floor(tileXForLon(lonAt(VIEW.cx + SPAN_X), ZOOM));
  const ty0 = Math.floor(tileYForLat(latAt(VIEW.cz - SPAN_Z), ZOOM));
  const ty1 = Math.floor(tileYForLat(latAt(VIEW.cz + SPAN_Z), ZOOM));

  const buckets = EPOCHS.map((e) => ({ ...e, n: 0, area: 0 }));
  const noYear = { key: "none", label: "года нет", n: 0, area: 0 };
  /** Год как есть (для гистограммы по десятилетиям): «нет» = null. */
  const yearHistogram = new Map();
  let totalArea = 0;
  let totalN = 0;
  let tiles = 0;

  for (let tx = tx0; tx <= tx1; tx += 1) {
    for (let ty = ty0; ty <= ty1; ty += 1) {
      const t = await archive.getZxy(ZOOM, tx, ty);
      if (!t) continue;
      tiles += 1;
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
        for (const r of sorted.slice(1)) {
          if (pointInRing(r[0][0], r[0][1], sorted[0])) area -= ringArea(r);
        }
        if (area < MIN_AREA) continue;
        const p = f.properties ?? {};
        const num = (v) => {
          if (v === null || v === undefined || v === "") return null;
          const n = Number(v);
          return Number.isFinite(n) ? n : null;
        };
        const year = num(p.year);
        const step = epochOf(year);
        if (step === null) {
          noYear.n += 1;
          noYear.area += area;
        } else {
          buckets[step].n += 1;
          buckets[step].area += area;
        }
        const hKey = year === null ? "нет" : String(Math.floor(year / 10) * 10);
        const h = yearHistogram.get(hKey) ?? { n: 0, area: 0 };
        h.n += 1;
        h.area += area;
        yearHistogram.set(hKey, h);
        totalArea += area;
        totalN += 1;
      }
    }
  }

  const share = (v) => (totalN ? (v / totalN) * 100 : 0);

  console.log(`архив z${header.maxZoom}, тайлов ${tiles} (z${ZOOM} ${tx0}..${tx1} / ${ty0}..${ty1})`);
  console.log(`домов ${totalN}, площадь застройки ${Math.round(totalArea / 1000)} тыс. м²`);
  console.log("\nЭПОХИ (цвет крыши в ?look=next):");
  const rows = [...buckets, noYear];
  for (const b of rows) {
    console.log(
      `  ${b.label.padEnd(12)} домов ${String(b.n).padStart(6)} (${share(b.n).toFixed(1)} %) · ` +
        `площадь ${((b.area / totalArea) * 100).toFixed(1)} %`,
    );
  }
  const withYearN = buckets.reduce((s, b) => s + b.n, 0);
  const withYearArea = buckets.reduce((s, b) => s + b.area, 0);
  console.log(
    `\nС годом: домов ${withYearN} (${share(withYearN).toFixed(1)} %) · площадь ${((withYearArea / totalArea) * 100).toFixed(1)} %; ` +
      `без года: ${noYear.n} (${share(noYear.n).toFixed(1)} %) / ${((noYear.area / totalArea) * 100).toFixed(1)} % площади`,
  );

  // Калибровка «площадь застройки → доля силуэта» та же, что в
  // look-next-threshold.mjs: крыша занимает 0,40 от площади пятна в пикселях
  // силуэта (замер ink-audit по крыше при пороге 6,3: 12,5 % площади → 5,0 %).
  const ROOF_FACTOR = 0.4;
  const predictedPaint = (withYearArea / totalArea) * ROOF_FACTOR * 100;
  console.log(
    `\nПрогноз краски в силуэте (крыша × ${ROOF_FACTOR}): ${predictedPaint.toFixed(1)} % — цель 12–20 %.`,
  );
  console.log("Средний год на дом с годом (взвешенно по площади) — см. year.json");

  const out = join(WEB_ROOT, "shots", "warm-city", "year.json");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      {
        zoom: ZOOM,
        tiles: `${tx0}..${tx1} / ${ty0}..${ty1}`,
        tileCount: tiles,
        view: VIEW,
        buildings: totalN,
        footprintKm2: Math.round(totalArea / 1e6),
        roofFactor: ROOF_FACTOR,
        buckets: rows.map((b) => ({
          key: b.key,
          label: b.label,
          houses: b.n,
          housesPct: share(b.n),
          areaPct: (b.area / totalArea) * 100,
        })),
        withYear: { houses: withYearN, housesPct: share(withYearN), areaPct: (withYearArea / totalArea) * 100 },
        noYear: { houses: noYear.n, housesPct: share(noYear.n), areaPct: (noYear.area / totalArea) * 100 },
        predictedPaintPct: predictedPaint,
        yearHistogram: [...yearHistogram.entries()]
          .map(([year, v]) => ({ year, houses: v.n, areaPct: (v.area / totalArea) * 100 }))
          .sort((a, b) => a.year.localeCompare(b.year)),
      },
      null,
      2,
    ),
    "utf8",
  );
  console.log(`\nJSON: ${out}`);
} finally {
  server.kill();
}
