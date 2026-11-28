// Пыль стройплощадок: красные частицы, улетающие по ветру от очага.
// Числа профиля — здесь, физика шлейфа — в общем `trail.ts` (одна на пыль и
// пыльцу), чтобы не было второй копии.
import type { Theme } from "../theme";
import {
  makeTrail,
  nearestSpots,
  trailCentroid,
  type ProjectedSpot,
  type Trail,
  type TrailPoint,
  type TrailProfile,
} from "./trail";

/** Цвет пыли: красно-оранжевый днём, глуше ночью. */
export const DUST_COLORS: Record<Theme, string> = {
  light: "#ff6b52",
  dark: "#e8604a",
};

/** Больше шести очагов в кадре — каша; берём ближайшие к центру. */
export const DUST_MAX_SOURCES = 6;

/** Профиль пыли: 12–20 точек, альфа 0,35–0,80, радиус 1–2,6 px. */
export const DUST_PROFILE: TrailProfile = {
  minPoints: 12,
  maxPoints: 20,
  alphaMin: 0.35,
  alphaMax: 0.8,
  minRadius: 1,
  maxRadius: 2.6,
  stride: 4,
  strideJitter: 3,
  spread: 6,
};

export const DUST_TRAIL_MIN_POINTS = DUST_PROFILE.minPoints;
export const DUST_TRAIL_MAX_POINTS = DUST_PROFILE.maxPoints;
export const DUST_ALPHA_MIN = DUST_PROFILE.alphaMin;
export const DUST_ALPHA_MAX = DUST_PROFILE.alphaMax;

export type DustPoint = TrailPoint;
export type DustTrail = Trail;

export type DustTrailOptions = {
  /** Очаг в экранных координатах. */
  x: number;
  y: number;
  /** Метеонаправление «откуда», как приходит из погоды. */
  windDirectionFrom: number;
  rand: () => number;
  timeSec: number;
};

/** Шлейф пыли от очага стройки. */
export function dustTrail(options: DustTrailOptions): DustTrail {
  return makeTrail({ ...options, profile: DUST_PROFILE });
}

/** Центр тяжести шлейфа относительно очага — для проверки «по ветру». */
export const dustCentroid = trailCentroid;

/** Не больше шести очагов, ближайшие к центру кадра. */
export function nearestDustSpots(
  spots: readonly ProjectedSpot[],
  centerX: number,
  centerY: number,
  limit: number = DUST_MAX_SOURCES,
): ProjectedSpot[] {
  return nearestSpots(spots, centerX, centerY, limit);
}
