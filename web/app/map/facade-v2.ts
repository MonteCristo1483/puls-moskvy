// ── P3.6 · v2 · ФАСАДНЫЕ ОКНА (fill-extrusion-pattern) ──────────────────────
//
// Дома v2 перестают быть белыми пластинами: на стене появляется рисунок окна.
// Только v2: `engine.ts` включает слой по `skinV2.facadeWindows`; в стиле v1 его
// нет вовсе, поэтому дамп v1 против фикстуры остаётся нулевым.
//
// Как устроено и почему именно так:
//
//   · `buildings-facade` — ОТДЕЛЬНЫЙ fill-extrusion слой на источнике
//     `buildings`, `minzoom 16` и фильтром по высоте (≥ 12 м — тот же порог,
//     что у ink). Ниже z16 окон нет, дальний план не трогаем: в кадре z16,5
//     это 40 домов на телефоне и 114 на десктопе (кап 150, как у ink).
//   · `fill-extrusion-pattern` — 3 текстуры 256² (panel / brick / stalin),
//     сгенерированные в runtime на canvas: тёмные прямоугольники на тоне
//     стены. Никаких фото-текстур, градиентов, blur и теней — плоская краска.
//     Тон стены берётся из палитры (`palette.mid`), поэтому `?tone=soft|hard`
//     меняет и стену, и рисунок окна.
//   · Крыша — отдельная плита `buildings-roof` (в движке уже есть): узор
//     ложится только на стену, верхняя грань extrusion'а перекрыта плитой.
//   · Выбранный дом (кислота #BFE21A) сюда не попадает: высота в expression
//     обнуляется по feature-state `selected`, его тело рисует
//     `buildings-selected-body`.
//
// Замер масштаба: для fill-extrusion-pattern координата по стене —
// `(edgeDistance, height·u_height_factor)`, поэтому рисунок привязан к метрам
// стены, а не к пикселям кадра. При pixelRatio 2 период текстуры — ~43 м по
// горизонтали и ~64 м по вертикали: шаг рисунка 16 px = ~2,7×4 м, окно
// `panel` 8×12 px = ~1,3×3 м. На кадре z16,5 это читаемая сетка, а не плиты.
import type { LayerSpecification } from "maplibre-gl";
import { mixHex } from "./palette";

export const FACADE_LAYER_ID = "buildings-facade";
/** Ниже этого зума окон нет: город читается массой, детализация — на крупном плане. */
export const FACADE_MIN_ZOOM = 16;
/** Порог высоты — как у ink: сараи и пристройки в окна не берём. */
export const FACADE_MIN_HEIGHT_M = 12;
/** Текстура 256² (требование блока: ≤ 8 текстур 256²). */
export const FACADE_TEXTURE_SIZE = 256;
/**
 * 2 = текстура показана в 128 CSS px: при fill-extrusion-pattern мир
 * масштабируется так, что 16 px рисунка = ~2,7 м стены. С 1 окна выходили
 * плитами 2,7×6 м; с 2 — 1,3×3 м, это читается как окно.
 */
export const FACADE_PIXEL_RATIO = 2;
export const FACADE_IMAGE_PREFIX = "facade-v2-";
export const FACADE_KINDS = ["panel", "brick", "stalin"] as const;
export type FacadePatternKind = (typeof FACADE_KINDS)[number];

/**
 * Плоская текстура КРЫШИ. Отдельное имя (не `facade-v2-*`), потому что это не
 * рисунок окна: 1 тон, 16², в счёт «≤8 оконных текстур 256²» не входит.
 *
 * Зачем крыше текстура, а не `fill-extrusion-color`: цветной шейдер MapLibre
 * добавляет ambient +0.03 (≈ +8 уровней) и рисует крышу на +7–8 светлее
 * палитры. Pattern-шейдер берёт тон из текстуры как есть — крыша совпадает с
 * `roof*` ролью до уровня, а не «примерно».
 */
export const ROOF_TONE_IMAGE_NAME = "facade-tone-roof";
export const ROOF_TONE_TEXTURE_SIZE = 16;

/** Имена картинок: по одному рисунку на тип дома. */
export const FACADE_IMAGE_NAMES: Record<FacadePatternKind, string> = {
  panel: `${FACADE_IMAGE_PREFIX}panel`,
  brick: `${FACADE_IMAGE_PREFIX}brick`,
  stalin: `${FACADE_IMAGE_PREFIX}stalin`,
};

export function facadeKindFromImageName(name: string): FacadePatternKind | null {
  for (const kind of FACADE_KINDS) {
    if (FACADE_IMAGE_NAMES[kind] === name) return kind;
  }
  return null;
}

type WindowGrid = {
  stepX: number;
  stepY: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  /** Кирпич: нечётные ряды сдвинуты на полшага — рисунок кладки. */
  shiftOddRows: boolean;
};

// Шаги кратны 256, чтобы текстура стыковалась без шва.
const GRIDS: Record<FacadePatternKind, WindowGrid> = {
  panel: {
    stepX: 16,
    stepY: 16,
    width: 8,
    height: 12,
    offsetX: 4,
    offsetY: 2,
    shiftOddRows: false,
  },
  brick: {
    stepX: 16,
    stepY: 16,
    width: 6,
    height: 12,
    offsetX: 3,
    offsetY: 2,
    shiftOddRows: true,
  },
  stalin: {
    stepX: 32,
    stepY: 32,
    width: 10,
    height: 18,
    offsetX: 11,
    offsetY: 7,
    shiftOddRows: false,
  },
};

/** Чернила окна — тот же ink v2, но смешанный с тоном стены (не чёрная дыра). */
const WINDOW_INK = "#0B0B0C";

/**
 * Рисунок фасада: тон стены + тёмные окна. Детерминированный (без Math.random),
 * чтобы кадры и пиксельные проверки повторялись прогон в прогон.
 */
export function makeFacadePatternImage(
  wall: string,
  kind: FacadePatternKind,
): ImageData {
  const size = FACADE_TEXTURE_SIZE;
  const grid = GRIDS[kind];
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d недоступен");
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, size, size);

  let seed = kind === "panel" ? 17 : kind === "brick" ? 43 : 71;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const pane = mixHex(wall, WINDOW_INK, kind === "stalin" ? 0.62 : 0.56);
  const paneDeep = mixHex(wall, WINDOW_INK, 0.74);
  const paneSoft = mixHex(wall, WINDOW_INK, 0.44);
  const cols = Math.round(size / grid.stepX);
  const rows = Math.round(size / grid.stepY);

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const shift =
        grid.shiftOddRows && row % 2 === 1 ? grid.stepX / 2 : 0;
      const x = (col * grid.stepX + grid.offsetX + shift) % size;
      const y = row * grid.stepY + grid.offsetY;
      const roll = rnd();
      // Редкие светлее/темнее — рисунок живой, но средний тон — стена.
      ctx.fillStyle = roll < 0.14 ? paneDeep : roll < 0.86 ? pane : paneSoft;
      ctx.fillRect(x, y, grid.width, grid.height);
      // Окно, срезанное кромкой текстуры, дорисовываем с другой стороны — шов.
      if (x + grid.width > size) {
        ctx.fillRect(x - size, y, grid.width, grid.height);
      }
    }
  }

  return ctx.getImageData(0, 0, size, size);
}

/**
 * Плоская текстура крыши: один тон, без рисунка. 16² достаточно — pattern
 * повторяется, а цвет постоянный; 256² здесь не нужен.
 */
export function makeRoofToneImage(roof: string): ImageData {
  const size = ROOF_TONE_TEXTURE_SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d недоступен");
  ctx.fillStyle = roof;
  ctx.fillRect(0, 0, size, size);
  return ctx.getImageData(0, 0, size, size);
}

/** Высота дома: нет height — 9 м (как в движке). */
const heightExpr = () => ["coalesce", ["get", "height"], 9];
/** Фильтр: только высокие (ближние) дома. Кап 150 держится этим порогом. */
export function facadeFilter(): unknown {
  return [">=", heightExpr(), FACADE_MIN_HEIGHT_M];
}

/**
 * Высота слоя: полная высота дома. Выбранному дому — 0 (его тело рисует
 * `buildings-selected-body` кислотой, окна на нём не нужны).
 */
export function facadeHeightExpr(): unknown {
  return ["case", ["to-boolean", ["feature-state", "selected"]], 0, heightExpr()];
}

/** Тип рисунка от высоты: панель / кирпич / сталинка. */
export function facadePatternExpr(): unknown {
  return [
    "case",
    [">=", heightExpr(), 40],
    FACADE_IMAGE_NAMES.stalin,
    [">=", heightExpr(), 24],
    FACADE_IMAGE_NAMES.brick,
    FACADE_IMAGE_NAMES.panel,
  ];
}

/**
 * Слой фасада. Никакого fill-extrusion-color: pattern-шейдер берёт цвет из
 * текстуры (тон стены уже в ней), а `fill-extrusion-vertical-gradient: false`
 * не даёт шейдеру затемнять стену — краска остаётся плоской.
 */
export function facadeLayerSpec(): LayerSpecification {
  return {
    id: FACADE_LAYER_ID,
    type: "fill-extrusion",
    source: "buildings",
    "source-layer": "buildings",
    minzoom: FACADE_MIN_ZOOM,
    filter: facadeFilter() as never,
    paint: {
      "fill-extrusion-pattern": facadePatternExpr() as never,
      "fill-extrusion-height": facadeHeightExpr() as never,
      "fill-extrusion-base": 0,
      "fill-extrusion-opacity": 1,
      "fill-extrusion-vertical-gradient": false,
    },
  };
}
