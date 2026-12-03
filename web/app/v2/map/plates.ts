// ── V2 · MAP PROTOTYPE · плашки, нарисованные в canvas ─────────────────────
//
// В проекте принципиально нет глиф-сервера и sprite-сервера, поэтому все
// картинки для symbol-слоёв рисуются здесь, на канвасе, и регистрируются
// через map.addImage:
//   · v2-label-plate  — бумажная плашка под текст подписи (9-slice, тянется
//                       по тексту через icon-text-fit; рамка честно 1 px);
//   · v2-poi-<type>   — квадратные плашки 22 px с силуэтом из icons.tsx;
//   · v2-target-plate — красная плашка цели 26 px.
//
// Крупный канвас (ratio = 2) — чтобы рамка и силуэт оставались однопиксельными
// на Retina: CSS-размер плашки задаётся pixelRatio при addImage.
import type { Map as MapLibreMap } from "maplibre-gl";
import { V2_ICON_PATHS } from "../icons";
import type { V2IconKey } from "../icons";
import { PLATE, V2_MAP as C } from "./tokens";

export const LABEL_PLATE = "v2-label-plate";
export const TARGET_PLATE = "v2-target-plate";

/** POI-категории кадра → силуэты из v2-языка (V2IconKey). */
export const POI_PLATES: { type: string; icon: V2IconKey }[] = [
  { type: "school", icon: "school" },
  { type: "kindergarten", icon: "kindergarten" },
  { type: "park", icon: "park" },
  { type: "shop", icon: "shop" },
  { type: "subway_entrance", icon: "subway_entrance" },
];

export const poiPlateName = (type: string) => `v2-poi-${type}`;

const RATIO = PLATE.ratio;
/** 1 CSS px в пикселях канваса. */
const BORDER = RATIO;

function makeCanvas(sizeCss: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sizeCss * RATIO);
  canvas.height = Math.round(sizeCss * RATIO);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d недоступен");
  return { canvas, ctx };
}

/** Бумага с рамкой ровно в один CSS-пиксель. */
function drawPlate(ctx: CanvasRenderingContext2D, w: number, h: number, fill: string) {
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = C.line;
  ctx.lineWidth = BORDER;
  const half = BORDER / 2;
  ctx.strokeRect(half, half, w - BORDER, h - BORDER);
}

/**
 * Силуэт 24×24 из ICON_PATHS. Линейные иконки (метро) рисуем штрихом —
 * иначе круг с буквой «М» заливается в сплошной диск и буква пропадает.
 */
function drawGlyph(
  ctx: CanvasRenderingContext2D,
  d: string,
  cx: number,
  cy: number,
  size: number,
  color: string,
  outlineOnly: boolean,
) {
  const path = new Path2D(d);
  const s = size / 24;
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(s, s);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.7;
  ctx.lineCap = "square";
  ctx.lineJoin = "miter";
  if (!outlineOnly) ctx.fill(path);
  ctx.stroke(path);
  ctx.restore();
}

function poiPlate(icon: V2IconKey): ImageData {
  const { canvas, ctx } = makeCanvas(PLATE.poi);
  drawPlate(ctx, canvas.width, canvas.height, C.paper);
  // Глиф 18 CSS px в плашке 22: линейные знаки (обводка, не силуэт) требуют
  // того же поля 1 px, что и канон 3D-плашки; заливка съела бы окна и рёбра.
  drawGlyph(
    ctx,
    V2_ICON_PATHS[icon],
    canvas.width / 2,
    canvas.height / 2,
    Math.round(18 * RATIO),
    C.ink,
    true,
  );
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** Плашка под подпись: 20×20, тянется серединами, рамка — по краям. */
function labelPlate(): { image: ImageData; stretch: [number, number]; content: [number, number, number, number] } {
  const { canvas, ctx } = makeCanvas(PLATE.label);
  const w = canvas.width;
  const border = BORDER;
  drawPlate(ctx, w, w, C.paper);
  return {
    image: ctx.getImageData(0, 0, w, w),
    stretch: [border + 1, w - border - 1],
    content: [border, border, w - border, w - border],
  };
}

/** Цель: красный квадрат с бумажным прицелом. */
function targetPlate(): ImageData {
  const { canvas, ctx } = makeCanvas(PLATE.target);
  const w = canvas.width;
  ctx.fillStyle = C.danger;
  ctx.fillRect(0, 0, w, w);
  ctx.strokeStyle = C.paper;
  ctx.lineWidth = BORDER;
  const inset = 7 * RATIO;
  ctx.strokeRect(inset, inset, w - inset * 2, w - inset * 2);
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = BORDER;
  ctx.strokeRect(BORDER / 2, BORDER / 2, w - BORDER, w - BORDER);
  return ctx.getImageData(0, 0, w, w);
}

/**
 * Регистрирует все картинки кадра. Вызывать после `load`: до первой
 * отрисовки картинки в атласе не нужны, а добавлять их в момент, когда
 * стиль ещё грузится, MapLibre не даёт.
 */
export function addPlateImages(map: MapLibreMap) {
  for (const { type, icon } of POI_PLATES) {
    const name = poiPlateName(type);
    if (map.hasImage(name)) continue;
    map.addImage(name, poiPlate(icon), { pixelRatio: RATIO });
  }

  if (!map.hasImage(LABEL_PLATE)) {
    const plate = labelPlate();
    map.addImage(LABEL_PLATE, plate.image, {
      pixelRatio: RATIO,
      stretchX: [plate.stretch],
      stretchY: [plate.stretch],
      content: plate.content,
    });
  }

  if (!map.hasImage(TARGET_PLATE)) {
    map.addImage(TARGET_PLATE, targetPlate(), { pixelRatio: RATIO });
  }
}
