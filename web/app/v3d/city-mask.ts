/**
 * Маска города: «точка в контуре» для домов и заливок.
 *
 * Контур — это список колец `CITY_OUTLINE_RINGS` (основной ринг + эксклавы),
 * метры сцены. Точка считается городской, если она внутри ЛЮБОГО кольца;
 * для колец с дырками (в ассете их нет, но API их не запрещает) работает
 * правило чётности: дырка приходит отдельным кольцом, и точка внутри неё даёт
 * чётное число пересечений — снаружи.
 *
 * Почему индекс, а не `pointInRing` из tiles.ts: контур — 583 + 3 281 точек,
 * а домов в тайле тысячи. При разборе тайла каждый дом проверяется один раз,
 * и прямая проверка по всем рёбрам (≈ 3 900) дала бы 3 900 × 17 000 ≈ 66 млн
 * операций на кадр города. Здесь рёбра разложены по полосам вдоль z (шаг
 * 250 м): у точки проверяются только рёбра своей полосы — в среднем 4–8,
 * то есть на три порядка дешевле. Сам индекс строится один раз при импорте
 * (≈ 4 тыс. рёбер, единицы миллисекунд).
 *
 * Это тот же контур, что у плиты, поэтому дом не может стоять «на бумаге»:
 * фильтр домов и плита читают один и тот же ассет.
 */
import { CITY_OUTLINE_RINGS } from "./city-outline";
import type { RingPoint } from "./terrain";

/** Шаг полос по z, м: ребро попадает во все полосы, которые пересекает. */
const BAND_M = 250;

type Edge = {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
};

const edges: Edge[] = [];
let minX = Infinity;
let maxX = -Infinity;
let minZ = Infinity;
let maxZ = -Infinity;

for (const ring of CITY_OUTLINE_RINGS) {
  const points: ReadonlyArray<RingPoint> = ring;
  for (let i = 0; i < points.length; i++) {
    const [x0, z0] = points[i];
    const [x1, z1] = points[(i + 1) % points.length];
    if (!Number.isFinite(x0) || !Number.isFinite(z0) || !Number.isFinite(x1) || !Number.isFinite(z1)) continue;
    // Горизонтальные рёбра (z0 === z1) не пересекают луч и в полосы не нужны.
    if (z0 === z1) continue;
    edges.push({ x0, z0, x1, z1 });
    if (x0 < minX) minX = x0;
    if (x0 > maxX) maxX = x0;
    if (x1 < minX) minX = x1;
    if (x1 > maxX) maxX = x1;
    if (z0 < minZ) minZ = z0;
    if (z0 > maxZ) maxZ = z0;
    if (z1 < minZ) minZ = z1;
    if (z1 > maxZ) maxZ = z1;
  }
}

const bandCount = edges.length > 0 ? Math.max(1, Math.ceil((maxZ - minZ) / BAND_M)) : 0;
/** Полосы: индексы рёбер, чей отрезок по z задевает полосу. */
const bands: number[][] = Array.from({ length: bandCount }, () => []);
for (let index = 0; index < edges.length; index++) {
  const edge = edges[index];
  const lo = Math.min(edge.z0, edge.z1);
  const hi = Math.max(edge.z0, edge.z1);
  const first = Math.min(bandCount - 1, Math.max(0, Math.floor((lo - minZ) / BAND_M)));
  const last = Math.min(bandCount - 1, Math.max(0, Math.floor((hi - minZ) / BAND_M)));
  for (let band = first; band <= last; band++) bands[band].push(index);
}

/** Границы города по всем кольцам, метры сцены. */
export const CITY_MASK_BOUNDS = {
  minX: edges.length > 0 ? minX : 0,
  maxX: edges.length > 0 ? maxX : 0,
  minZ: edges.length > 0 ? minZ : 0,
  maxZ: edges.length > 0 ? maxZ : 0,
} as const;

/** Сколько колец в маске (основной ринг + эксклавы). */
export const CITY_MASK_RINGS = CITY_OUTLINE_RINGS.length;

/**
 * Точка (x, z) в метрах сцены внутри контура города (чётность пересечений
 * луча +x с рёбрами своей полосы). Эксклавы — отдельные кольца, дырки —
 * тоже кольца, поэтому правило одно для всей маски.
 */
export function cityContains(x: number, z: number): boolean {
  if (bands.length === 0) return false;
  if (x < minX || x > maxX || z < minZ || z > maxZ) return false;
  const bandIndex = Math.min(bandCount - 1, Math.max(0, Math.floor((z - minZ) / BAND_M)));
  const list = bands[bandIndex];
  let inside = false;
  for (let i = 0; i < list.length; i++) {
    const edge = edges[list[i]];
    const { x0, z0, x1, z1 } = edge;
    // Луч в +x: считаем только рёбра, пересекающие горизонталь z.
    if (z0 > z !== z1 > z) {
      const crossX = x0 + ((z - z0) * (x1 - x0)) / (z1 - z0);
      if (x < crossX) inside = !inside;
    }
  }
  return inside;
}
