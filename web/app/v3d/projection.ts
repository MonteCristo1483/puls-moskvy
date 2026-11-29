/**
 * Проекция пробы Фазы 1: метры вокруг опорной точки (Сокольники, Матросская
 * Тишина — тот же центр, что в Фазе 0) и слippy-тайлы buildings.pmtiles.
 *
 * Городская сцена живёт в метрах от ORIGIN: на 20 км от центра float32 даёт
 * точность ~2 мм, поэтому сцену можно держать в мировых метрах без тайловых
 * матриц.
 */

export const ORIGIN = { lat: 55.79004, lon: 37.69255 } as const;

export const M_PER_DEG_LAT = 110540;
export const M_PER_DEG_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);

/** Артефакт нарезан tippecanoe до z14 включительно (проверено по заголовку). */
export const MIN_TILE_ZOOM = 9;
export const MAX_TILE_ZOOM = 14;
export const TILE_EXTENT = 16384;

export type XY = [number, number];

/** Долгота/широта → метры сцены (x — восток, z — юг, как в Фазе 0). */
export function metersAt(lon: number, lat: number): XY {
  return [(lon - ORIGIN.lon) * M_PER_DEG_LON, -(lat - ORIGIN.lat) * M_PER_DEG_LAT];
}

/** Метры сцены → долгота/широта (для выбора тайлов по камере). */
export function lonAt(x: number): number {
  return ORIGIN.lon + x / M_PER_DEG_LON;
}

export function latAt(z: number): number {
  return ORIGIN.lat - z / M_PER_DEG_LAT;
}

/** Slippy-координата тайла по долготе (дробная). */
export function tileXForLon(lon: number, z: number): number {
  return ((lon + 180) / 360) * 2 ** z;
}

/** Slippy-координата тайла по широте (дробная, y растёт на юг). */
export function tileYForLat(lat: number, z: number): number {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
}

/** Точка в координатах тайла (0..extent) → [x, z] в метрах сцены. */
export function tilePointToMeters(
  z: number,
  tx: number,
  ty: number,
  extent: number,
  px: number,
  py: number,
): XY {
  const n = 2 ** z;
  const lon = 360 * ((tx + px / extent) / n) - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI;
  return metersAt(lon, lat);
}

/** Размер тайла в метрах по долготе (широта Москвы). */
export function tileSizeM(z: number): number {
  return (40075016.686 * Math.cos((ORIGIN.lat * Math.PI) / 180)) / 2 ** z;
}

/** Ключ тайла — он же ключ кэша. */
export function tileKey(z: number, x: number, y: number): string {
  return `${z}/${x}/${y}`;
}
