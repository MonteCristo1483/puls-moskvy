#!/usr/bin/env node
// Выбор порога «редкого акцента» для `?look=next`: сколько ПЛОЩАДИ КРЫШ
// попадает в каждый класс данных около камеры продукта.
//
// Зачем: в кадре доля краски меряется как площадь насыщенных пикселей внутри
// силуэта. Краска в режиме акцента лежит на КРЫШЕ (как у D/E), стены — бумага,
// поэтому доля краски ≈ (доля площади крыш класса) × (доля крыш в силуэте).
// Значит порог можно выбрать по данным, а не подбором на кадре.
//
// Считаем честно: тот же архив `public/data/buildings.pmtiles`, тот же разбор
// MVT (кольца, буферные копии, минимальная площадь 20 м²), та же проекция.
// Камера продукта — 760 м высоты кадра, центр (325, 240) м (session.ts).
//
// Запуск (из `web/`): node scripts/look-next-threshold.mjs
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PORT = Number(process.env.DATA_PORT ?? 4196);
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

  // Классы: балл (D), этажи (E), год (F) — те же пороги, что в color-modes.ts.
  const score = (v) => (v === null ? "нет" : v < 5 ? "балл<5,0" : v < 6.5 ? "5,0–6,4" : "≥6,5");
  const score7 = (v) => (v === null ? "нет" : v < 7 ? "<7,0" : "≥7,0");
  const floors = (h) => (h <= 6.5 ? "1–2 эт." : h <= 16.5 ? "3–5 эт." : h <= 28.5 ? "6–9 эт." : "10+ эт.");
  const yearOf = (y) => (y === null ? "нет" : y < 1917 ? "до 1917" : y < 1992 ? "1918–1991" : "1992+");

  const acc = (bucket) => ({ area: 0, n: 0 });
  const byScore = new Map();
  const byScore7 = new Map();
  const byFloors = new Map();
  const byYear = new Map();
  /** Сырой балл (округлён до 0,1) → площадь: для лестницы порогов. */
  const rawScore = new Map();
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
        // Буферная копия соседнего тайла — не наш дом.
        const xs = rings.flat().map((p) => p[0]);
        const ys = rings.flat().map((p) => p[1]);
        const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        if (box[2] <= 0 || box[0] >= extent || box[3] <= 0 || box[1] >= extent) continue;
        // Площадь: внешнее кольцо минус дырки (вложенные кольца).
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
        const levelsRaw = num(p.levels);
        const levels = levelsRaw !== null && levelsRaw >= 1 && levelsRaw <= 60 ? Math.round(levelsRaw) : null;
        const hRaw = num(p.height);
        const height = hRaw !== null && hRaw > 0 ? Math.min(hRaw, 300) : levels !== null ? Math.min(levels * 3, 300) : 12;
        const index = num(p.index);
        const year = num(p.year);
        const add = (map, key) => {
          const b = map.get(key) ?? acc();
          b.area += area;
          b.n += 1;
          map.set(key, b);
        };
        add(byScore, score(index));
        add(byScore7, score7(index));
        add(byFloors, floors(height));
        add(byYear, yearOf(year));
        if (index !== null) {
          const key = Math.round(index * 10) / 10;
          const b = rawScore.get(key) ?? acc();
          b.area += area;
          b.n += 1;
          rawScore.set(key, b);
        }
        totalArea += area;
        totalN += 1;
      }
    }
  }

  const print = (title, map) => {
    console.log(`\n${title}`);
    for (const [key, b] of [...map.entries()].sort((a, b) => b[1].area - a[1].area)) {
      console.log(
        `  ${key.padEnd(12)} домов ${String(b.n).padStart(6)} (${((b.n / totalN) * 100).toFixed(1)} %) · ` +
        `площадь ${((b.area / totalArea) * 100).toFixed(1)} %`,
      );
    }
  };

  console.log(`архив z${header.maxZoom}, тайлов ${tiles} (z${ZOOM} ${tx0}..${tx1} / ${ty0}..${ty1})`);
  console.log(`домов ${totalN}, площадь застройки ${Math.round(totalArea / 1000)} тыс. м²`);
  print("БАЛЛ (D):", byScore);
  print("БАЛЛ, порог 7,0:", byScore7);
  print("ЭТАЖИ (E):", byFloors);
  print("ГОД (F):", byYear);

  // Лестница порогов: сколько площади крыш набирает «балл ≥ порога».
  const ladder = [5, 5.5, 6, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 7, 7.5, 8];
  const ladderRows = [];
  /**
   * Пересчёт «площадь застройки → доля силуэта». Не догадка: калибровка по
   * первому замеру ink-audit, где красилась только крыша при пороге 6,3 —
   * 12,5 % площади застройки дали 5,0 % силуэта (коэффициент 0,40 для крыши).
   * В `?look=next` красится объём (стена + крыша), а крыши — 57,5 % силуэта,
   * поэтому объём даёт ту же долю, что и площадь застройки, × 0,40 / 0,575.
   */
  const ROOF_SHARE = 0.575;
  const ROOF_FACTOR = 0.4;
  const VOLUME_FACTOR = ROOF_FACTOR / ROOF_SHARE;
  console.log(
    `\nБАЛЛ ≥ порога: площадь застройки → ожидаемая доля краски в силуэте ` +
    `(объём: коэффициент ${VOLUME_FACTOR.toFixed(2)} = 0,40 / ${ROOF_SHARE}):`,
  );
  for (const t of ladder) {
    let area = 0;
    let n = 0;
    for (const [v, b] of rawScore) {
      if (v !== null && v >= t) {
        area += b.area;
        n += b.n;
      }
    }
    const areaPct = (area / totalArea) * 100;
    const housesPct = (n / totalN) * 100;
    const paintPct = areaPct * VOLUME_FACTOR;
    ladderRows.push({ min: t, houses: n, housesPct, areaPct, paintPct });
    console.log(
      `  ≥ ${t.toFixed(1)}: домов ${String(n).padStart(5)} (${housesPct.toFixed(1)} %) · ` +
      `площадь ${areaPct.toFixed(1)} % → краска ≈ ${paintPct.toFixed(1)} % силуэта`,
    );
  }

  // JSON для галереи: порог выбран по этим числам, а не на глаз.
  const out = join(WEB_ROOT, "shots", "look-next", "threshold.json");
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
        roofShareMeasured: ROOF_SHARE,
        volumeFactor: VOLUME_FACTOR,
        chosenMin: 6.2,
        ladder: ladderRows,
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
