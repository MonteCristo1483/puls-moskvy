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
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SOURCE = join(WEB_ROOT, "public", "data", "moskva-outline.geojson");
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

const module = `/**
 * Контур Москвы (основной внешний ринг) — ОТСЛЕЖИВАЕМЫЙ ассет, без fetch.
 *
 * Почему не GeoJSON из \`web/public/data/\`: папка в .gitignore и в снапшот
 * деплоя не входит — на проде рантайм-загрузка дала бы 404 и пустую плиту.
 *
 * Источник: \`web/public/data/moskva-outline.geojson\` (FeatureCollection,
 * Polygon, один внешний ринг, ${lonlat.length} точек, обход CCW, [lon, lat]).
 * Упрощение: Дуглас–Пекер, допуск ${TOL} м, ${lonlat.length} → ${rounded.length} точек
 * (\`node scripts/make-city-outline.mjs --tol=${TOL}\`).
 * Проверка (метры сцены, projection.ts):
 *   площадь ${(beforeArea / 1e6).toFixed(2)} → ${(afterArea / 1e6).toFixed(2)} км² (${areaDrift >= 0 ? "+" : ""}${areaDrift.toFixed(3)} %);
 *   bbox ${(beforeBox.width / 1000).toFixed(2)}×${(beforeBox.height / 1000).toFixed(2)} → ${(afterBox.width / 1000).toFixed(2)}×${(afterBox.height / 1000).toFixed(2)} км (${widthDrift.toFixed(3)} / ${heightDrift.toFixed(3)} %).
 * Геодезическая площадь исходного ринга (сфера R = 6 371 007,2 м) — 2 470,31 км².
 * Точки — парами [lon, lat]; в метры сцены переводятся той же проекцией, что
 * тайлы и дома, поэтому плита совпадает с городом.
 */
import { metersAt } from "./projection";
import type { PlateRings, RingPoint } from "./terrain";

/** Контур в градусах: [lon, lat] парами, ${rounded.length} точек. */
const OUTLINE_LONLAT: readonly number[] = [
${lines.join("\n")}
];

const pairs: RingPoint[] = [];
for (let i = 0; i < OUTLINE_LONLAT.length; i += 2) {
  pairs.push(metersAt(OUTLINE_LONLAT[i], OUTLINE_LONLAT[i + 1]));
}

/** Кольца плиты в метрах сцены: пока один основной ринг, эксклавы — потом. */
export const CITY_OUTLINE_RINGS: PlateRings = [pairs];
`;

mkdirSync(dirname(TARGET), { recursive: true });
writeFileSync(TARGET, module);
console.log(`записан ${TARGET}`);
