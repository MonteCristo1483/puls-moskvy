// Пыльца: жёлтые частицы у зелёных зон, только апрель–сентябрь.
//
// Источника данных о пыльце не существует: это приближение по сезону и паркам
// из OpenStreetMap, а не замер. Физика шлейфа — общая (`trail.ts`), цвет и
// числа профиля — только здесь.
import type { Theme } from "../theme";
import { makeTrail, type Trail, type TrailProfile } from "./trail";

/** Цвет пыльцы: тёплый жёлтый днём, приглушённый ночью. */
export const POLLEN_COLORS: Record<Theme, string> = {
  light: "#ffd166",
  dark: "#e8b84f",
};

/** Больше пяти очагов в кадре — каша; берём ближайшие к центру. */
export const POLLEN_MAX_SOURCES = 5;

/** Профиль пыльцы: 10–20 точек, альфа 0,25–0,70, точки мельче пыли. */
export const POLLEN_PROFILE: TrailProfile = {
  minPoints: 10,
  maxPoints: 20,
  alphaMin: 0.25,
  alphaMax: 0.7,
  minRadius: 0.8,
  maxRadius: 1.8,
  stride: 4,
  strideJitter: 3,
  spread: 5,
};

export const POLLEN_ALPHA_MIN = POLLEN_PROFILE.alphaMin;
export const POLLEN_ALPHA_MAX = POLLEN_PROFILE.alphaMax;

/** Сезон пыльцы: апрель–сентябрь включительно (4…9). */
export const POLLEN_SEASON_FROM = 4;
export const POLLEN_SEASON_TO = 9;

export function isPollenSeason(month: number): boolean {
  if (!Number.isFinite(month)) return false;
  return month >= POLLEN_SEASON_FROM && month <= POLLEN_SEASON_TO;
}

/**
 * Месяц пыльцы, 1–12.
 *
 * `?month=7` — оверрайд только для проверок и кадров (как `?theme=` и `?t=`):
 * календарный тест иначе зависел бы от даты запуска. В обычной работе
 * параметра нет и берётся реальная московская дата (UTC+3 без перехода на
 * летнее время).
 */
export function pollenMonth(
  search: string,
  now: number = Date.now(),
): number {
  const raw = new URLSearchParams(search).get("month");
  if (raw !== null) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 12) return parsed;
  }
  return new Date(now + 3 * 60 * 60 * 1000).getUTCMonth() + 1;
}

export type PollenTrailOptions = {
  /** Очаг (парк) в экранных координатах. */
  x: number;
  y: number;
  windDirectionFrom: number;
  rand: () => number;
  timeSec: number;
};

/** Шлейф пыльцы от парка. */
export function pollenTrail(options: PollenTrailOptions): Trail {
  return makeTrail({ ...options, profile: POLLEN_PROFILE });
}
