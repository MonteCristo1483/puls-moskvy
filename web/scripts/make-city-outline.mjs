#!/usr/bin/env node
// Генератор отслеживаемого контура города: web/app/v3d/city-outline.ts.
//
//   node scripts/make-city-outline.mjs [--tol=160]
//
// Источник — `web/public/data/moskva-outline.geojson` (в git не входит: папка
// `web/public/data/` в .gitignore и в снапшот деплоя не попадает). Поэтому в
// репозиторий кладётся упрощённый контур как ассет: 2 288 точек → ~580. На
// плите шириной 90 км 160 м — это полпикселя на кадре города, а площадь и bbox
// держатся в 0,5 %. Скрипт печатает до/после, чтобы числа в шапке модуля не
// расходились с данными.
//
// Эксклавы. Москва не односвязная: в moskva-outline.geojson только основной
// внешний ринг, а Зеленоград, Восточный, южное Бекасово и мелкие острова в него
// не входят. Их берём как union всех районов (`public/data/districts/<id>/
// district.geojson`, polygon-clipping) и оставляем фрагменты, которые лежат
// ВНЕ основного ринга: у них пересечение с рингом ≈ 0. Основной ринг при этом
// не пересобирается из районов — он остаётся ровно тем же ассетом, что раньше
// (иначе уехала бы площадь плиты 2446,08 км² и кромка кадра по умолчанию).
// Сам union районов даёт 10 фрагментов — основной + 9 эксклавов, что совпадает
// с записью в terrain.ts: «Москва не односвязная (union районов даёт 10
// фрагментов)».
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pc from "polygon-clipping";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SOURCE = join(WEB_ROOT, "public", "data", "moskva-outline.geojson");
const DISTRICTS = join(WEB_ROOT, "public", "data", "districts");
const TARGET = join(WEB_ROOT, "app", "v3d", "city-outline.ts");

const tolArg = process.argv.find((arg) => arg.startsWith("--tol="));
const TOL = tolArg ? Number(tolArg.slice("--tol=".length)) : 160;

const ORIGIN = { lat: 55.79004, lon: 37.69255 };
const M_PER_DEG_LAT = 110540;
const M_PER_DEG_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const meters = (lon, lat) => [(lon - ORIGIN.lon) * M_PER_DEG_LON, -(lat - ORIGIN.lat) * M_PER_DEG_LAT];

const ringArea = (points) => {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, z0] = points[i];
    const [x1, z1] = points[(i + 1) % points.length];
    sum += x0 * z1 - x1 * z0;
  }
  return Math.abs(sum / 2);
};
const bounds = (points) => {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { width: maxX - minX, height: maxZ - minZ };
};

/** Douglas–Peucker для незамкнутой ломаной. */
function simplifyOpen(points, tol) {
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  const distance = (p, a, b) => {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    return Math.abs((p[0] - a[0]) * dz - (p[1] - a[1]) * dx) / len;
  };
  while (stack.length > 0) {
    const [start, end] = stack.pop();
    let max = 0;
    let index = -1;
    for (let i = start + 1; i < end; i++) {
      const d = distance(points[i], points[start], points[end]);
      if (d > max) {
        max = d;
        index = i;
      }
    }
    if (max > tol && index > 0) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Кольцо упрощается двумя половинами: от самой дальней от [0] точки. */
function simplifyRing(points, tol) {
  let far = 0;
  let farDist = -1;
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i][0] - points[0][0], points[i][1] - points[0][1]);
    if (d > farDist) {
      farDist = d;
      far = i;
    }
  }
  const head = simplifyOpen(points.slice(0, far + 1), tol);
  const tail = simplifyOpen([...points.slice(far), points[0]], tol);
  return [...head.slice(0, -1), ...tail.slice(0, -1)];
}

/** Кольцо без повторов подряд и без замыкающей точки (в градусах). */
function openRing(ring) {
  const points = [];
  for (const point of ring) {
    const last = points.length > 0 ? points[points.length - 1] : null;
    if (last && last[0] === point[0] && last[1] === point[1]) continue;
    points.push([point[0], point[1]]);
  }
  if (points.length > 1) {
    const first = points[0];
    const last = points[points.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) points.pop();
  }
  return points;
}

/** Настоящее пересечение двух отрезков (общие вершины и касания не считаем). */
function segmentsCross(a, b, c, d) {
  const orient = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = orient(a, b, c);
  const d2 = orient(a, b, d);
  const d3 = orient(c, d, a);
  const d4 = orient(c, d, b);
  return (d1 > 0) !== (d2 > 0) && (d3 > 0) !== (d4 > 0);
}

/** Сколько самопересечений у кольца (для упрощённого кольца — проверка). */
function ringSelfCrossings(points) {
  const n = points.length;
  let crossings = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = points[j];
      const d = points[(j + 1) % n];
      if (segmentsCross(a, b, c, d)) crossings++;
    }
  }
  return crossings;
}

/**
 * Упрощение, которое не ломает кольцо: Дуглас–Пекер на узком фрагменте может
 * «вывернуть» контур (сегменты пересекаются) — тогда допуск уменьшаем вдвое.
 * Если даже исходное кольцо с самопересечением (данные), оставляем как есть.
 */
function simplifyRingSafe(metersRing, tol) {
  for (let t = tol; t >= 10; t /= 2) {
    const candidate = simplifyRing(metersRing, t);
    if (candidate.length < 3) continue;
    if (ringSelfCrossings(candidate) === 0) return { ring: candidate, tol: t };
  }
  return { ring: metersRing, tol: 0 };
}

const geo = JSON.parse(readFileSync(SOURCE, "utf8"));
const raw = geo.features[0].geometry.coordinates[0];
let lonlat = raw;
const [flon, flat] = lonlat[0];
const [llon, llat] = lonlat[lonlat.length - 1];
if (flon === llon && flat === llat) lonlat = lonlat.slice(0, -1);

const sourceMeters = lonlat.map(([lon, lat]) => meters(lon, lat));
const simplified = simplifyRing(sourceMeters, TOL);

// В файл кладём lon/lat, округлённые до 1e-6° (~0,11 м), — источник правды
// географический, а метры сцены считаются той же проекцией, что тайлы.
const rounded = simplified.map(([x, z]) => {
  const lon = ORIGIN.lon + x / M_PER_DEG_LON;
  const lat = ORIGIN.lat - z / M_PER_DEG_LAT;
  return [Number(lon.toFixed(6)), Number(lat.toFixed(6))];
});
const afterMeters = rounded.map(([lon, lat]) => meters(lon, lat));

const beforeArea = ringArea(sourceMeters);
const afterArea = ringArea(afterMeters);
const beforeBox = bounds(sourceMeters);
const afterBox = bounds(afterMeters);
const areaDrift = ((afterArea - beforeArea) / beforeArea) * 100;
const widthDrift = ((afterBox.width - beforeBox.width) / beforeBox.width) * 100;
const heightDrift = ((afterBox.height - beforeBox.height) / beforeBox.height) * 100;

/* ------------------------------------------------------------- эксклавы */

/** Все внешние ринги районов города (полигоны и мультиполигоны). */
function districtPolygons() {
  if (!existsSync(DISTRICTS)) {
    console.warn(`нет ${DISTRICTS} — эксклавы не считаю (нужен public/data)`);
    return null;
  }
  const dirs = readdirSync(DISTRICTS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const polygons = [];
  let files = 0;
  for (const id of dirs) {
    const file = join(DISTRICTS, id, "district.geojson");
    if (!existsSync(file)) continue;
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    files++;
    const features = parsed.features ?? [parsed];
    for (const feature of features) {
      const geometry = feature.geometry ?? feature;
      if (!geometry?.coordinates) continue;
      if (geometry.type === "Polygon") polygons.push(geometry.coordinates);
      else if (geometry.type === "MultiPolygon") polygons.push(...geometry.coordinates);
    }
  }
  console.log(`районов с district.geojson: ${files}, полигонов: ${polygons.length}`);
  return polygons;
}

/** Площадь полигона polygon-clipping (внешний ринг минус дырки), м². */
const polygonAreaM2 = (polygon) => {
  let area = 0;
  for (let r = 0; r < polygon.length; r++) {
    const ring = polygon[r].map(([lon, lat]) => meters(lon, lat));
    const value = ringArea(ring);
    area += r === 0 ? value : -value;
  }
  return Math.abs(area);
};

/**
 * Эксклавы: union районов → части, которые НЕ лежат в основном ринге.
 * Основной ринг берём из moskva-outline.geojson (не из районов), поэтому его
 * площадь и кромка не меняются.
 */
function exclaves(mainRingLonLat, mainAssetAreaM2) {
  const polygons = districtPolygons();
  if (!polygons || polygons.length === 0) return [];
  const union = pc.union(polygons[0], ...polygons.slice(1));
  console.log(`union районов: ${union.length} фрагментов`);
  const mainPolygon = [openRing(mainRingLonLat)];
  const result = [];
  for (const part of union) {
    const partArea = polygonAreaM2(part);
    const overlap = pc.intersection(part, mainPolygon);
    let overlapArea = 0;
    for (const piece of overlap) overlapArea += polygonAreaM2(piece);
    const shareInMain = partArea > 0 ? (overlapArea / partArea) * 100 : 100;
    // Основной фрагмент union на 100 % лежит в ринге; эксклавы — на 0 %.
    if (shareInMain >= 50) continue;
    const ring = openRing(part[0]);
    const metersRing = ring.map(([lon, lat]) => meters(lon, lat));
    // Упрощение с проверкой: если 160 м «выворачивает» узкий фрагмент, допуск
    // уменьшается, пока кольцо не станет простым. Иначе остров-бабочка даёт
    // неверную площадь и кривую плиту.
    const cleaned = simplifyRingSafe(metersRing, TOL);
    if (cleaned.ring.length < 3) {
      // Крошечный фрагмент (сотые км²) на допуске 160 м схлопывается —
      // оставляем исходное кольцо, иначе остров пропадёт с плиты.
      result.push({
        lonlat: ring.map(([lon, lat]) => [Number(lon.toFixed(6)), Number(lat.toFixed(6))]),
        areaM2: partArea,
        simplified: false,
        tol: 0,
      });
      continue;
    }
    const roundedRing = cleaned.ring.map(([x, z]) => {
      const lon = ORIGIN.lon + x / M_PER_DEG_LON;
      const lat = ORIGIN.lat - z / M_PER_DEG_LAT;
      return [Number(lon.toFixed(6)), Number(lat.toFixed(6))];
    });
    const areaAfter = ringArea(roundedRing.map(([lon, lat]) => meters(lon, lat)));
    result.push({
      lonlat: roundedRing,
      areaM2: areaAfter,
      sourceAreaM2: partArea,
      simplified: cleaned.ring !== metersRing,
      tol: cleaned.tol,
    });
  }
  result.sort((a, b) => b.areaM2 - a.areaM2);
  const total = result.reduce((sum, item) => sum + item.areaM2, 0);
  console.log(
    `эксклавы вне основного ринга: ${result.length} фрагментов, ` +
      `${(total / 1e6).toFixed(2)} км²; основной ринг ${(mainAssetAreaM2 / 1e6).toFixed(2)} км²; ` +
      `плита целиком ${((mainAssetAreaM2 + total) / 1e6).toFixed(2)} км²`,
  );
  for (const item of result) {
    const [minLon, minLat, maxLon, maxLat] = (() => {
      let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
      for (const [lon, lat] of item.lonlat) {
        minLon = Math.min(minLon, lon);
        minLat = Math.min(minLat, lat);
        maxLon = Math.max(maxLon, lon);
        maxLat = Math.max(maxLat, lat);
      }
      return [minLon, minLat, maxLon, maxLat];
    })();
    console.log(
      `  ${(item.areaM2 / 1e6).toFixed(3)} км², ${item.lonlat.length} т.` +
        `${item.simplified ? ` (tol ${item.tol} м)` : " (без упрощения)"}, ` +
        `bbox ${minLon.toFixed(4)}…${maxLon.toFixed(4)} / ${minLat.toFixed(4)}…${maxLat.toFixed(4)}`,
    );
  }
  return result;
}

const exclaveRings = exclaves(lonlat, afterArea);

// Приёмка геометрии: кольца не должны самопересекаться, иначе площадь и
// триангуляция плиты врут (был баг «бабочки» на одном эксклаве).
const crossingsOf = (ring) => ringSelfCrossings(ring.map(([lon, lat]) => meters(lon, lat)));
const mainCrossings = crossingsOf(rounded);
const exclaveCrossings = exclaveRings.reduce((sum, item) => sum + crossingsOf(item.lonlat), 0);
console.log(`самопересечения колец: основной ${mainCrossings}, эксклавы ${exclaveCrossings}`);
if (mainCrossings > 0 || exclaveCrossings > 0) {
  console.warn("ВНИМАНИЕ: кольцо самопересекается — площадь/триангуляция плиты будут неверными");
}

/* -------------------------------------------------------------- запись */

const km2 = (m2) => (m2 / 1e6).toFixed(2);

console.log(
  `точек ${lonlat.length} → ${rounded.length} (tol ${TOL} м); ` +
    `площадь ${(beforeArea / 1e6).toFixed(2)} → ${(afterArea / 1e6).toFixed(2)} км² ` +
    `(${areaDrift >= 0 ? "+" : ""}${areaDrift.toFixed(3)} %); ` +
    `bbox ${(beforeBox.width / 1000).toFixed(2)}×${(beforeBox.height / 1000).toFixed(2)} → ` +
    `${(afterBox.width / 1000).toFixed(2)}×${(afterBox.height / 1000).toFixed(2)} км ` +
    `(${widthDrift.toFixed(3)} / ${heightDrift.toFixed(3)} %)`,
);

const numbers = rounded.flat();
const lines = [];
for (let i = 0; i < numbers.length; i += 16) {
  lines.push(`  ${numbers.slice(i, i + 16).join(", ")},`);
}
if (lines.length > 0) lines[lines.length - 1] = lines[lines.length - 1].replace(/,$/, "");

const totalExclaveM2 = exclaveRings.reduce((sum, item) => sum + item.areaM2, 0);
const exclaveLines = [];
for (const item of exclaveRings) {
  const flat = item.lonlat.flat();
  const body = [];
  for (let i = 0; i < flat.length; i += 16) {
    body.push(`    ${flat.slice(i, i + 16).join(", ")},`);
  }
  if (body.length > 0) body[body.length - 1] = body[body.length - 1].replace(/,$/, "");
  exclaveLines.push(`  // ${(item.areaM2 / 1e6).toFixed(3)} км², ${item.lonlat.length} точек\n  [\n${body.join("\n")}\n  ],`);
}
const exclavesBlock =
  exclaveRings.length > 0
    ? `/**
 * Эксклавы основного ринга, градусы [lon, lat] парами (по кольцу).
 * Источник — union районов \`public/data/districts/<id>/district.geojson\`
 * (polygon-clipping), фрагменты вне основного ринга; упрощение тем же
 * Дугласом–Пекером, ${TOL} м. Это ${exclaveRings.length} фрагментов, суммарно
 * ${(totalExclaveM2 / 1e6).toFixed(2)} км² (Зеленоград ${(exclaveRings[0] ? exclaveRings[0].areaM2 / 1e6 : 0).toFixed(2)} км² и др.).
 */
const EXCLAVES_LONLAT: readonly (readonly number[])[] = [
${exclaveLines.join("\n")}
];`
    : `/** Эксклавы не сгенерированы (нет public/data) — только основной ринг. */
const EXCLAVES_LONLAT: readonly (readonly number[])[] = [];`;

const module = `/**
 * Контур Москвы и её эксклавы — ОТСЛЕЖИВАЕМЫЙ ассет, без fetch.
 *
 * Почему не GeoJSON из \`web/public/data/\`: папка в .gitignore и в снапшот
 * деплоя не входит — на проде рантайм-загрузка дала бы 404 и пустую плиту.
 *
 * Основной ринг. Источник: \`web/public/data/moskva-outline.geojson\`
 * (FeatureCollection, Polygon, один внешний ринг, ${lonlat.length} точек,
 * обход CCW, [lon, lat]). Упрощение: Дуглас–Пекер, допуск ${TOL} м,
 * ${lonlat.length} → ${rounded.length} точек
 * (\`node scripts/make-city-outline.mjs --tol=${TOL}\`).
 * Проверка (метры сцены, projection.ts):
 *   площадь ${(beforeArea / 1e6).toFixed(2)} → ${(afterArea / 1e6).toFixed(2)} км² (${areaDrift >= 0 ? "+" : ""}${areaDrift.toFixed(3)} %);
 *   bbox ${(beforeBox.width / 1000).toFixed(2)}×${(beforeBox.height / 1000).toFixed(2)} → ${(afterBox.width / 1000).toFixed(2)}×${(afterBox.height / 1000).toFixed(2)} км (${widthDrift.toFixed(3)} / ${heightDrift.toFixed(3)} %).
 * Геодезическая площадь исходного ринга (сфера R = 6 371 007,2 м) — 2 470,31 км².
 *
 * Эксклавы. Основной ринг в moskva-outline.geojson один, а Москва не
 * односвязная: union всех районов деплоя даёт 10 фрагментов — основной плюс
 * ${exclaveRings.length} эксклавов (Зеленоград, Восточный, южное Бекасово и мелкие).
 * Их площади и границы — в блоке EXCLAVES_LONLAT ниже. Плита принимает список
 * колец (PlateRings), поэтому каждый фрагмент получает свою плиту-остров, а
 * дома Зеленограда стоят на своей плите, а не на бумаге.
 *
 * Точки — парами [lon, lat]; в метры сцены переводятся той же проекцией, что
 * тайлы и дома, поэтому плита совпадает с городом.
 */
import { metersAt } from "./projection";
import type { PlateRings, RingPoint } from "./terrain";

/** Контур в градусах: [lon, lat] парами, ${rounded.length} точек. */
const OUTLINE_LONLAT: readonly number[] = [
${lines.join("\n")}
];

${exclavesBlock}

/** Плоское кольцо lon/lat → кольцо в метрах сцены. */
const toRing = (values: readonly number[]): RingPoint[] => {
  const ring: RingPoint[] = [];
  for (let i = 0; i < values.length; i += 2) {
    ring.push(metersAt(values[i], values[i + 1]));
  }
  return ring;
};

/**
 * Кольца плиты в метрах сцены: основной ринг первым, дальше эксклавы.
 * Первое кольцо — то же, что раньше (583 точки, 2446,08 км²): площадь и кромка
 * дефолтного кадра не меняются, эксклавы только добавляют острова.
 */
export const CITY_OUTLINE_RINGS: PlateRings = [
  toRing(OUTLINE_LONLAT),
  ...EXCLAVES_LONLAT.map(toRing),
];

/** Сколько эксклавов: 0 — только основной ринг (ассет без public/data). */
export const CITY_EXCLAVE_COUNT = EXCLAVES_LONLAT.length;
`;

mkdirSync(dirname(TARGET), { recursive: true });
writeFileSync(TARGET, module);
console.log(`записан ${TARGET}`);
