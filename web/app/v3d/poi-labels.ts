/**
 * POI-плашки в 3D: source-layer `poi` из `overlays.pmtiles` (те же точки, что
 * у 2D-слоя `poi-labels`), только текст в DOM — канон `3D-MODEL-SPEC §5`.
 *
 * Данные приходят тем же конвейером, что basemap/redzones: `request(key,z,x,y)`
 * из `startBaseFetch`, выгрузка — `drop(key)` из `removeTile`. Своей сетки и
 * своего цикла нет. Тайлы читаются только с `POI_MIN_ZOOM` (z13–z14): на
 * обзоре города плашек нет.
 *
 * Отбор кадра (жадный, детерминированный):
 *   · подпись — `name` из тайла, а если имени нет — тип словом (`KIND`, те же
 *     слова, что у 2D-слоя POI);
 *   · приоритет типа: метро, школа, сад, парк; магазин и электричка — только
 *     при высоте камеры ниже `NEAR_HEIGHT_M` (два уровня плотности);
 *   · сортировка по приоритету, затем по расстоянию до центра экрана;
 *   · не более `MAX_PLATES` плашек на кадр;
 *   · пересечений нет: плашка, чей прямоугольник ближе `MIN_GAP_PX` к уже
 *     поставленной, пропускается (зазор меряется по фактическим offsetWidth/
 *     offsetHeight, а не по длине строки).
 *
 * Пересборка набора — по флагу (`needsSelect`) при смене тайлов, LOD или вида;
 * спокойный кадр DOM не трогает. Проекция — общий `projectToScreen`, тот же,
 * что у `ANNOTATIONS`.
 *
 * Вид один (утверждается, без буквенных вариантов): кислотный квадрат 22×22
 * с кольцом 1 px `#0b0b0c` и пиктограммой 18 px; имя — mono 12 px на бумажной
 * подложке справа, только на близкой камере (H < 500 м). Плашки включены
 * по умолчанию; `?plates=0` выключает слой.
 */
import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import type * as THREE from "three";
import { ICON_PATHS, type IconKey } from "../icons";
import { OVERLAYS_URL } from "./redzones-layer";
import { TILE_EXTENT, tilePointToMeters } from "./projection";
import { projectToScreen } from "./screen-project";

/** Жёсткий кап плашек на кадр (канон: ограничивать число объектов на экране). */
export const MAX_PLATES = 24;
/** Минимальный zoom тайлов: ниже z13 POI не грузим и слой скрыт. */
export const POI_MIN_ZOOM = 13;
/** Магазины и электрички — только на близкой камере. */
export const NEAR_HEIGHT_M = 500;
/** Минимальный зазор между прямоугольниками плашек, CSS px. */
export const MIN_GAP_PX = 24;
/** Поле от края кадра, CSS px. */
const MARGIN_PX = 6;
/** Вынос плашки над точкой, CSS px. */
const LIFT_PX = 16;

/** Пиктограмма типа — путь из общего набора `ICON_PATHS` (тот же, что у 2D). */
const ICON: Record<string, IconKey> = {
  subway_entrance: "subway_entrance",
  school: "school",
  kindergarten: "kindergarten",
  park: "park",
  rail_platform: "rail_platform",
  shop: "shop",
};

const SVG_NS = "http://www.w3.org/2000/svg";

/** Подпись типа, когда у POI нет имени (2D-словарь `map/poi.ts`, без импорта maplibre). */
const KIND: Record<string, string> = {
  subway_entrance: "Метро",
  school: "Школа",
  kindergarten: "Сад",
  park: "Парк",
  rail_platform: "Электричка",
  shop: "Магазин",
};

const PRIORITY: Record<string, number> = {
  subway_entrance: 0,
  school: 1,
  kindergarten: 2,
  park: 3,
  rail_platform: 4,
  shop: 5,
};

/** Ближний кадр: магазины и платформы получают право на плашку. */
const isNear = (viewHeight: number): boolean => viewHeight < NEAR_HEIGHT_M;

const allowedType = (type: string, near: boolean): boolean => {
  if (type === "shop" || type === "rail_platform") return near;
  return type in PRIORITY;
};

export type PoiFeature = { type: string; name: string; x: number; z: number };

/** Разбор одного тайла: точки известного типа (имя не обязательно). */
export function parsePoiTile(
  data: ArrayBuffer,
  z: number,
  tx: number,
  ty: number,
): PoiFeature[] {
  const tile = new VectorTile(new PbfReader(data));
  const layer = tile.layers.poi;
  if (!layer) return [];
  const extent = layer.extent || TILE_EXTENT;
  const out: PoiFeature[] = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 1) continue;
    const type = String(feature.properties?.type ?? "");
    if (!(type in PRIORITY)) continue;
    // Имя есть только у части POI (школы): без него подпись берётся из типа.
    const name = String(feature.properties?.name ?? "").trim();
    const point = feature.loadGeometry()[0]?.[0];
    if (!point) continue;
    const [x, zz] = tilePointToMeters(z, tx, ty, extent, point.x, point.y);
    out.push({ type, name, x, z: zz });
  }
  return out;
}

type Handle = {
  root: HTMLElement;
  dot: HTMLElement;
  plate: HTMLElement;
  glyph: HTMLElement;
  icon: SVGPathElement;
  fallback: HTMLElement;
  name: HTMLElement;
};

type Placed = {
  feature: PoiFeature;
  handle: Handle;
  /** Прямоугольник плашки в CSS px кадра. */
  box: { x: number; y: number; w: number; h: number };
};

export type PoiLabels = {
  /** Корень слоя: его монтирует сцена. */
  layer: HTMLElement;
  request: (key: string, z: number, x: number, y: number) => void;
  drop: (key: string) => void;
  /** LOD по фактическому zoom тайлов сцены (`Scene3dStats.tileZoom`). */
  setTileZoom: (zoom: number) => void;
  /**
   * Обновление набора/позиций. `viewChanged` — камера или размер изменились;
   * без него и без новых тайлов DOM не трогается.
   */
  update: (
    camera: THREE.Camera,
    width: number,
    height: number,
    viewHeight: number,
    viewChanged: boolean,
  ) => void;
  stats: () => { plates: number; poi: number };
  dispose: () => void;
};

const gapBetween = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): number => {
  // Зазор по каждой оси; отрицательный — прямоугольники перекрываются.
  const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w));
  const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h));
  return Math.max(gapX, gapY);
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), Math.max(min, max));

export function createPoiLabels(): PoiLabels {
  const archive = new PMTiles(OVERLAYS_URL);

  const layer = document.createElement("div");
  layer.className = "poi-labels";
  layer.dataset.plates = "1";
  layer.dataset.near = "0";
  layer.setAttribute("aria-hidden", "true");

  const pool: Handle[] = [];
  for (let i = 0; i < MAX_PLATES; i++) {
    const root = document.createElement("div");
    root.className = "poi-label";
    root.hidden = true;
    const dot = document.createElement("i");
    dot.className = "poi-label__dot";
    const plate = document.createElement("span");
    plate.className = "poi-label__plate";
    const glyph = document.createElement("i");
    glyph.className = "poi-label__glyph";
    // Та же геометрия, что у иконок погоды: 18 px, штрих 2 unit (1,5 px).
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "square");
    svg.setAttribute("stroke-linejoin", "miter");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const icon = document.createElementNS(SVG_NS, "path");
    svg.append(icon);
    // Неизвестный тип — точка вместо пиктограммы (букв в языке нет).
    const fallback = document.createElement("i");
    fallback.className = "poi-label__fallback";
    glyph.append(svg, fallback);
    const text = document.createElement("span");
    text.className = "poi-label__text";
    const name = document.createElement("span");
    name.className = "poi-label__name";
    text.append(name);
    plate.append(glyph, text);
    root.append(dot, plate);
    layer.appendChild(root);
    pool.push({ root, dot, plate, glyph, icon, fallback, name });
  }

  const tiles = new Map<string, PoiFeature[]>();
  const pending = new Map<string, number>();
  let seq = 0;
  let enabled = true;
  let inRange = false;
  let disposed = false;
  let tileZoom = 0;
  let near = false;
  let needsSelect = true;
  let placed: Placed[] = [];
  let total = 0;

  const wants = (): boolean => enabled && inRange && !disposed;

  const applyVisibility = (): void => {
    layer.style.display = wants() ? "" : "none";
  };

  const drop = (key: string): void => {
    pending.delete(key);
    if (tiles.delete(key)) needsSelect = true;
  };

  const request = (key: string, z: number, x: number, y: number): void => {
    if (!wants() || z < POI_MIN_ZOOM || tiles.has(key) || pending.has(key)) return;
    const generation = ++seq;
    pending.set(key, generation);
    archive
      .getZxy(z, x, y)
      .then((raw) => {
        if (pending.get(key) !== generation) return;
        pending.delete(key);
        if (!raw || !wants()) return;
        let features: PoiFeature[] = [];
        try {
          features = parsePoiTile(raw.data, z, x, y);
        } catch (error) {
          console.warn("[city] poi-тайл не разобран", key, error);
          return;
        }
        if (features.length > 0) {
          tiles.set(key, features);
          needsSelect = true;
        }
      })
      .catch((error) => {
        if (pending.get(key) === generation) pending.delete(key);
        if (!disposed) console.warn("[city] poi-тайл не загружен", key, error);
      });
  };

  /**
   * Жадный отбор: сортировка по типу и расстоянию до центра, затем зазор по
   * фактическим прямоугольникам. Ручки берутся по одной из пула, поэтому DOM
   * не растёт от числа POI.
   */
  const select = (camera: THREE.Camera, width: number, height: number): void => {
    needsSelect = false;
    if (!wants()) {
      for (const handle of pool) handle.root.hidden = true;
      placed = [];
      layer.dataset.count = "0";
      return;
    }

    const cx = width / 2;
    const cy = height / 2;
    type Candidate = { feature: PoiFeature; sx: number; sy: number; dist: number };
    const candidates: Candidate[] = [];
    const seen = new Set<string>();
    total = 0;
    for (const features of tiles.values()) {
      for (const feature of features) {
        total++;
        if (!allowedType(feature.type, near)) continue;
        // Один POI попадает в буфер соседних тайлов: ключ гасит дубли.
        const key = `${feature.type}|${feature.name}|${Math.round(feature.x)}|${Math.round(feature.z)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const point = projectToScreen(camera, width, height, feature.x, 0, feature.z);
        if (!point) continue;
        const [sx, sy] = point;
        const dx = sx - cx;
        const dy = sy - cy;
        candidates.push({ feature, sx, sy, dist: dx * dx + dy * dy });
      }
    }

    candidates.sort(
      (a, b) =>
        PRIORITY[a.feature.type] - PRIORITY[b.feature.type] || a.dist - b.dist,
    );

    placed = [];
    for (const candidate of candidates) {
      if (placed.length >= MAX_PLATES) break;
      const kind = KIND[candidate.feature.type] ?? "";
      // Подпись: имя из данных, а если его нет — тип словом (тот же словарь, что
      // в 2D). Пустую строку не рисуем.
      const label = candidate.feature.name || kind;
      if (!label) continue;
      const handle = pool[placed.length];
      const icon = ICON[candidate.feature.type];
      const path = icon ? ICON_PATHS[icon] : "";
      handle.glyph.dataset.icon = path ? "1" : "0";
      handle.icon.setAttribute("d", path);
      handle.name.textContent = label;
      handle.root.hidden = false;
      const w = handle.plate.offsetWidth;
      const h = handle.plate.offsetHeight;
      const box = {
        x: clamp(candidate.sx - w / 2, MARGIN_PX, width - w - MARGIN_PX),
        y: clamp(candidate.sy - h - LIFT_PX, MARGIN_PX, height - h - MARGIN_PX),
        w,
        h,
      };
      if (placed.some((other) => gapBetween(other.box, box) < MIN_GAP_PX)) continue;
      handle.plate.style.left = `${box.x}px`;
      handle.plate.style.top = `${box.y}px`;
      handle.dot.style.left = `${candidate.sx}px`;
      handle.dot.style.top = `${candidate.sy}px`;
      placed.push({ feature: candidate.feature, handle, box });
    }

    for (let i = placed.length; i < pool.length; i++) pool[i].root.hidden = true;
    layer.dataset.count = String(placed.length);
  };

  return {
    layer,
    request,
    drop,
    setTileZoom: (zoom) => {
      if (zoom === tileZoom) return;
      tileZoom = zoom;
      inRange = tileZoom >= POI_MIN_ZOOM;
      needsSelect = true;
      applyVisibility();
    },
    update: (camera, width, height, viewHeight, viewChanged) => {
      if (disposed) return;
      const nextNear = isNear(viewHeight);
      if (nextNear !== near) {
        near = nextNear;
        layer.dataset.near = near ? "1" : "0";
        needsSelect = true;
      }
      if (needsSelect || viewChanged) select(camera, width, height);
    },
    stats: () => ({ plates: placed.length, poi: total }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      enabled = false;
      tiles.clear();
      pending.clear();
      placed = [];
      layer.remove();
    },
  };
}
