import { ICON_PATHS } from "../icons";
import type { IconKey } from "../icons";

// D2: геометрия глифа внутри белой «головы» пина. Один набор чисел на весь
// интерфейс — пины на карте рисуются здесь, а e2e-тест берёт те же константы
// и проверяет пиксели на настоящем канвасе, а не копию расчёта.
//
// Цель: глиф вместе с обводкой занимает 0,55–0,70 диаметра белого круга,
// обводка после масштаба — 1,8–2,0 CSS px. Масштаб выводится из этих двух
// чисел, поэтому при смене радиуса круга пропорции остаются те же:
//   painted = fraction · 2r
//   scale   = (painted − strokePx) / referenceBBox
//   lineWidth = strokePx / scale
// Для r = 5,2 и bbox 18: scale = 0,27, lineWidth ≈ 7,04 unit, обводка 1,9 px.
export const POI_CIRCLE = { x: 12, y: 10, r: 5.2 } as const;
/** Разрешение растра пина: 24 CSS px × 2 (см. poi.ts). */
export const POI_PIXEL_RATIO = 2;
/** Доля диаметра круга, которую глиф занимает вместе с обводкой. */
export const POI_GLYPH_FRACTION = 0.65;
/** Толщина обводки в CSS px после масштаба. */
export const POI_GLYPH_STROKE_PX = 1.9;
/** Опорный bbox, относительно которого считается масштаб (unit). */
export const POI_GLYPH_REFERENCE_BBOX = 18;
/** Масштаб глифа: 24-unit путь → пиксели круга. */
export const POI_GLYPH_SCALE =
  (POI_GLYPH_FRACTION * POI_CIRCLE.r * 2 - POI_GLYPH_STROKE_PX) /
  POI_GLYPH_REFERENCE_BBOX;
export const POI_GLYPH_LINE_WIDTH = POI_GLYPH_STROKE_PX / POI_GLYPH_SCALE;

/**
 * Рисует глиф в координатах 24×24, отцентрованный в белом круге пина.
 * Вызывается после ctx.scale(POI_PIXEL_RATIO) — как и остальная капля.
 *
 * P3.3: `center` — точка центра глифа. По умолчанию белый круг капли (v1);
 * прямоугольная плашка v2 центрирует глиф в геометрическом центре квадрата.
 * Масштаб и путь не меняются — «глиф как есть».
 */
export function drawPoiGlyph(
  ctx: CanvasRenderingContext2D,
  icon: IconKey,
  color: string,
  center: { x: number; y: number } = POI_CIRCLE,
): void {
  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.scale(POI_GLYPH_SCALE, POI_GLYPH_SCALE);
  ctx.translate(-12, -12);
  ctx.strokeStyle = color;
  ctx.lineWidth = POI_GLYPH_LINE_WIDTH;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D(ICON_PATHS[icon]));
  ctx.restore();
}
