// Шлейф частиц от очага (пыль стройки, пыльца парка) — общая физика.
//
// Чистая геометрия без canvas: точки считаются из ветра и времени. Профиль
// (сколько точек, какие альфы и радиусы) задаёт вызывающий, поэтому у пыли и
// пыльцы один код, а различаются только числа и цвет.
import { flightBearingDeg } from "./wind";

export type TrailPoint = {
  x: number;
  y: number;
  radius: number;
  alpha: number;
};

export type Trail = {
  points: TrailPoint[];
  /** Азимут шлейфа — для проверок направления. */
  bearing: number;
};

export type TrailProfile = {
  /** Диапазон числа точек в шлейфе. */
  minPoints: number;
  maxPoints: number;
  /** Альфа у очага и в конце шлейфа. */
  alphaMin: number;
  alphaMax: number;
  /** Радиус точки, px. */
  minRadius: number;
  maxRadius: number;
  /** Базовый шаг вдоль ветра и случайная добавка к нему, px. */
  stride: number;
  strideJitter: number;
  /** Поперечный разброс точек, px (полуширина). */
  spread: number;
};

export type TrailOptions = {
  /** Очаг в экранных координатах. */
  x: number;
  y: number;
  /** Метеонаправление «откуда», как приходит из погоды. */
  windDirectionFrom: number;
  rand: () => number;
  timeSec: number;
  profile: TrailProfile;
};

/**
 * Шлейф: каждая следующая точка дальше по ветру от очага, альфа гаснет к
 * концу, поперёк — лёгкое покачивание. Центр тяжести остаётся строго по
 * азимуту ветра.
 */
export function makeTrail(options: TrailOptions): Trail {
  const { x, y, windDirectionFrom, rand, timeSec, profile } = options;
  const bearing = flightBearingDeg(windDirectionFrom);
  const rad = (bearing * Math.PI) / 180;
  const dirX = Math.sin(rad);
  const dirY = -Math.cos(rad);
  const perpX = Math.cos(rad);
  const perpY = Math.sin(rad);
  const span = Math.max(0, profile.maxPoints - profile.minPoints);
  const count = profile.minPoints + Math.round(rand() * span);
  const points: TrailPoint[] = [];
  for (let index = 0; index < count; index += 1) {
    const progress = index / Math.max(1, count - 1);
    const along = 3 + index * (profile.stride + rand() * profile.strideJitter);
    const sway = Math.sin(timeSec * 1.1 + index * 0.7) * 1.5;
    const across = (rand() - 0.5) * profile.spread + sway;
    points.push({
      x: x + dirX * along + perpX * across,
      y: y + dirY * along + perpY * across,
      radius:
        profile.minRadius + rand() * (profile.maxRadius - profile.minRadius),
      alpha: profile.alphaMax - (profile.alphaMax - profile.alphaMin) * progress,
    });
  }
  return { points, bearing };
}

/** Центр тяжести шлейфа относительно очага — для проверки «по ветру». */
export function trailCentroid(
  trail: Trail,
  x: number,
  y: number,
): { dx: number; dy: number } {
  if (trail.points.length === 0) return { dx: 0, dy: 0 };
  let sumX = 0;
  let sumY = 0;
  for (const point of trail.points) {
    sumX += point.x;
    sumY += point.y;
  }
  return {
    dx: sumX / trail.points.length - x,
    dy: sumY / trail.points.length - y,
  };
}

export type ProjectedSpot = { x: number; y: number };

/**
 * Не больше `limit` очагов в кадре, ближайшие к центру: дальше начинается
 * каша из шлейфов. Чистая функция — проверяется без карты.
 */
export function nearestSpots(
  spots: readonly ProjectedSpot[],
  centerX: number,
  centerY: number,
  limit: number,
): ProjectedSpot[] {
  return [...spots]
    .map((spot) => ({
      spot,
      distance: Math.hypot(spot.x - centerX, spot.y - centerY),
    }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, Math.max(0, limit))
    .map((entry) => entry.spot);
}
