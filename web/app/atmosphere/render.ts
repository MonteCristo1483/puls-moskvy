// Рисование атмосферы на canvas 2D. Отдельно от геометрии: здесь только
// canvas-состояние и кисти, никакой React-логики.
import type { Theme } from "../theme";
import {
  POLLEN_COLORS,
  POLLEN_SPRITE_RADIUS_SCALE,
  pollenSpriteStops,
} from "./pollen";
import {
  flightVector,
  snowSwayPx,
  SNOW_SPRITE_RADIUS_SCALE,
  SNOW_SPRITE_STOPS,
  type FogPuff,
  type RainDrop,
  type SnowBucket,
  type SnowFlake,
} from "./precip";
import { FOG_VEIL_ALPHA } from "./sky";
import {
  RIBBON_SPRITE_STOPS,
  ribbonAxis,
  ribbonDots,
  type WindRibbon,
} from "./streams";
import type { Trail } from "./trail";

const TAU = Math.PI * 2;

function rgba(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Кадр всегда начинается с очистки: один canvas на все слои атмосферы. */
export function clearAtmosphere(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  ctx.clearRect(0, 0, width, height);
}

// ── Ленты ветра ──────────────────────────────────────────────────────────

/** Размер битмапа спрайта ленты: рисуем масштабом, без потери мягкости. */
const RIBBON_SPRITE_PX = 48;
const ribbonSpriteCache: Record<string, HTMLCanvasElement | null> = {};

/** Спрайт точки ленты: светлое ядро, голубой ореол, прозрачный край. */
function ribbonSprite(theme: Theme): HTMLCanvasElement | null {
  const cached = ribbonSpriteCache[theme];
  if (cached) return cached;
  const size = RIBBON_SPRITE_PX;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const gradient = ctx.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2,
  );
  for (const stop of RIBBON_SPRITE_STOPS[theme]) {
    gradient.addColorStop(stop.at, `rgba(${stop.color},${stop.alpha})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  ribbonSpriteCache[theme] = canvas;
  return canvas;
}

/** Во сколько раз спрайт точки шире ядра: 2,2 — ореол вокруг ленты. */
const RIBBON_HALO_SCALE = 2.2;
/** Цвет ядра и ореола ленты ветра по теме. */
const RIBBON_CORE: Record<Theme, string> = {
  light: "#e8f7ff",
  dark: "#d8eeff",
};
const RIBBON_HALO: Record<Theme, string> = {
  light: "#7fd3ff",
  dark: "#699ed3",
};
/** Цвет ядра и ореола пыльцевой ленты по теме. */
const POLLEN_CORE: Record<Theme, string> = {
  light: "#ffe9a8",
  dark: "#f0cf7c",
};
/** Доля длины у концов, где полоса гаснет. */
const BAND_TAPER = 0.12;

type BandGeometry = {
  path: Path2D;
  start: { x: number; y: number };
  end: { x: number; y: number };
};

/** Осевая линия ленты как Path2D: по ней рисуем ядро и ореол. */
function ribbonBandPath(
  ribbon: WindRibbon,
  bearingDeg: number,
  anchorX: number,
  anchorY: number,
  timeSec: number,
): BandGeometry {
  const rad = (bearingDeg * Math.PI) / 180;
  const dirX = Math.sin(rad);
  const dirY = -Math.cos(rad);
  const perpX = Math.cos(rad);
  const perpY = Math.sin(rad);
  const steps = 48;
  const path = new Path2D();
  let start = { x: anchorX, y: anchorY };
  let end = { x: anchorX, y: anchorY };
  for (let index = 0; index <= steps; index += 1) {
    const u = index / steps;
    const along = (u - 0.5) * ribbon.length;
    const lateral = ribbon.offset + ribbonAxis(ribbon, u, timeSec);
    const x = anchorX + dirX * along + perpX * lateral;
    const y = anchorY + dirY * along + perpY * lateral;
    if (index === 0) {
      start = { x, y };
      path.moveTo(x, y);
    } else {
      path.lineTo(x, y);
    }
    end = { x, y };
  }
  return { path, start, end };
}

/**
 * Полоса ленты: мягкий ореол ×2,2 и светлое ядро. Оба штриха гаснут к концам
 * по градиенту вдоль ветра — лента растворяется в воздухе, а не обрывается.
 */
function strokeBand(
  ctx: CanvasRenderingContext2D,
  ribbon: WindRibbon,
  band: BandGeometry,
  coreColor: string,
  haloColor: string,
  opacity: number,
): void {
  const gradient = (
    color: string,
    alpha: number,
  ): CanvasGradient => {
    const value = ctx.createLinearGradient(
      band.start.x,
      band.start.y,
      band.end.x,
      band.end.y,
    );
    value.addColorStop(0, rgba(color, 0));
    value.addColorStop(BAND_TAPER, rgba(color, alpha));
    value.addColorStop(1 - BAND_TAPER, rgba(color, alpha));
    value.addColorStop(1, rgba(color, 0));
    return value;
  };
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Ореол
  ctx.strokeStyle = gradient(haloColor, ribbon.haloAlpha * opacity);
  ctx.lineWidth = ribbon.halfWidth * 2 * RIBBON_HALO_SCALE;
  ctx.stroke(band.path);
  // Ядро
  ctx.strokeStyle = gradient(coreColor, ribbon.coreAlpha * opacity);
  ctx.lineWidth = ribbon.halfWidth * 2;
  ctx.stroke(band.path);
}

export type DrawRibbonsOptions = {
  ctx: CanvasRenderingContext2D;
  ribbons: readonly WindRibbon[];
  theme: Theme;
  bearingDeg: number;
  /** Точка привязки: центр экрана для ветра, очаг парка для пыльцы. */
  anchorX: number;
  anchorY: number;
  timeSec: number;
  speedPx: number;
  /** Прозрачность группы 0…1 (переходы неба). */
  opacity: number;
};

/**
 * Ленты: точки едут вдоль S-кривой, у каждой — спрайт ядро+ореол. Концы
 * ленты гаснут по smoothstep, поэтому лента «растворяется» в воздухе.
 * Возвращает число нарисованных точек.
 */
export function drawRibbons(options: DrawRibbonsOptions): number {
  const {
    ctx,
    ribbons,
    theme,
    bearingDeg,
    anchorX,
    anchorY,
    timeSec,
    speedPx,
    opacity,
  } = options;
  if (opacity <= 0.01 || ribbons.length === 0) return 0;
  const sprite = ribbonSprite(theme);
  if (!sprite) return 0;
  let drawn = 0;
  for (const ribbon of ribbons) {
    const band = ribbonBandPath(
      ribbon,
      bearingDeg,
      anchorX,
      anchorY,
      timeSec,
    );
    strokeBand(
      ctx,
      ribbon,
      band,
      RIBBON_CORE[theme],
      RIBBON_HALO[theme],
      opacity,
    );
    const dots = ribbonDots(ribbon, {
      bearingDeg,
      anchorX,
      anchorY,
      timeSec,
      speedPx,
    });
    for (const dot of dots) {
      const halo = dot.radius * RIBBON_HALO_SCALE;
      const size = halo * 2;
      ctx.globalAlpha = dot.alpha * opacity;
      ctx.drawImage(sprite, dot.x - halo, dot.y - halo, size, size);
      drawn += 1;
    }
  }
  ctx.globalAlpha = 1;
  return drawn;
}

// ── Дождь ────────────────────────────────────────────────────────────────

/**
 * Дождь: штрихи строго вдоль вектора ветра. Хвост штриха смотрит против
 * движения, поэтому капля читается летящей по ветру. Альфу квантуем на
 * ступени и рисуем пачками: сотни одиночных stroke в кадре дороже, чем
 * восемь путей.
 */
export function drawRain(
  ctx: CanvasRenderingContext2D,
  drops: readonly RainDrop[],
  bearingDeg: number,
  color: string,
  opacity: number,
): void {
  if (opacity <= 0.01 || drops.length === 0) return;
  const { dx, dy } = flightVector(bearingDeg);
  const buckets = 8;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.lineCap = "round";
  for (let bucket = 0; bucket < buckets; bucket += 1) {
    const low = bucket / buckets;
    const high = (bucket + 1) / buckets;
    ctx.globalAlpha = ((low + high) / 2) * opacity;
    ctx.beginPath();
    let hasDrops = false;
    for (const drop of drops) {
      // drop.alpha лежит в 0,3…0,75 — нормируем в 0…1 для ступени.
      const level = Math.min(0.999, Math.max(0, (drop.alpha - 0.3) / 0.45));
      if (Math.floor(level * buckets) !== bucket) continue;
      hasDrops = true;
      ctx.moveTo(drop.x, drop.y);
      ctx.lineTo(drop.x - dx * drop.length, drop.y - dy * drop.length);
    }
    if (hasDrops) ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

// ── Снег ─────────────────────────────────────────────────────────────────

/** Снег: спрайт с радиальным градиентом, без второго круга и без кольца. */
export function drawSnow(
  ctx: CanvasRenderingContext2D,
  flakes: readonly SnowFlake[],
  opacity: number,
  timeSec: number,
): void {
  if (opacity <= 0.01 || flakes.length === 0) return;
  for (const flake of flakes) {
    const sprite = snowSprite(flake.bucket);
    if (!sprite) continue;
    const halo = flake.radius * SNOW_SPRITE_RADIUS_SCALE;
    const size = halo * 2;
    ctx.globalAlpha = flake.alpha * opacity;
    ctx.drawImage(
      sprite,
      flake.baseX + snowSwayPx(flake, timeSec) - halo,
      flake.y - halo,
      size,
      size,
    );
  }
  ctx.globalAlpha = 1;
}

/** Размеры битмапов спрайта по ведрам (мелкий/средний/крупный). */
const SNOW_SPRITE_BITMAP_PX = [24, 36, 48];
const snowSpriteCache: Array<HTMLCanvasElement | null> = [null, null, null];

/**
 * Спрайт снежинки: один радиальный градиент из стопов (монотонная альфа).
 * Пререндерится один раз на ведро размера — в кадре только drawImage.
 */
function snowSprite(bucket: SnowBucket): HTMLCanvasElement | null {
  const cached = snowSpriteCache[bucket];
  if (cached) return cached;
  const size = SNOW_SPRITE_BITMAP_PX[bucket];
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const gradient = ctx.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2,
  );
  for (const stop of SNOW_SPRITE_STOPS) {
    gradient.addColorStop(stop.at, `rgba(${stop.color},${stop.alpha})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  snowSpriteCache[bucket] = canvas;
  return canvas;
}

// ── Туман ────────────────────────────────────────────────────────────────

/**
 * Туман: общая вуаль снизу вверх (альфа ≤ 0,12) плюс крупные мягкие клочья.
 * Карта остаётся различимой — это видимость, а не белая заливка.
 */
export function drawFog(
  ctx: CanvasRenderingContext2D,
  puffs: readonly FogPuff[],
  color: string,
  opacity: number,
  width: number,
  height: number,
): void {
  if (opacity <= 0.01 || puffs.length === 0) return;
  const veil = ctx.createLinearGradient(0, height, 0, 0);
  veil.addColorStop(0, rgba(color, FOG_VEIL_ALPHA * opacity));
  veil.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, width, height);

  for (const puff of puffs) {
    const gradient = ctx.createRadialGradient(
      puff.x,
      puff.y,
      0,
      puff.x,
      puff.y,
      puff.radius,
    );
    gradient.addColorStop(0, rgba(color, puff.alpha * opacity));
    gradient.addColorStop(0.55, rgba(color, puff.alpha * 0.85 * opacity));
    gradient.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = gradient;
    ctx.fillRect(
      puff.x - puff.radius,
      puff.y - puff.radius,
      puff.radius * 2,
      puff.radius * 2,
    );
  }
}

// ── Шлейфы (пыль) ────────────────────────────────────────────────────────

/** Шлейф частиц пыли: точки с угасанием к концу. */
export function drawTrails(
  ctx: CanvasRenderingContext2D,
  trails: readonly Trail[],
  color: string,
  opacity: number,
): void {
  if (opacity <= 0.01 || trails.length === 0) return;
  ctx.fillStyle = color;
  for (const trail of trails) {
    for (const point of trail.points) {
      ctx.globalAlpha = point.alpha * opacity;
      ctx.beginPath();
      ctx.arc(point.x, point.y, point.radius, 0, TAU);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

// ── Пыльца ───────────────────────────────────────────────────────────────

/** Спрайт пыльцы: один мягкий градиент на тему, без дуг и кольца. */
const pollenSpriteCache: Record<string, HTMLCanvasElement | null> = {};

function pollenSprite(theme: Theme): HTMLCanvasElement | null {
  const cached = pollenSpriteCache[theme];
  if (cached) return cached;
  const size = 48;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const gradient = ctx.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2,
  );
  for (const stop of pollenSpriteStops(theme)) {
    gradient.addColorStop(stop.at, `rgba(${stop.color},${stop.alpha})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  pollenSpriteCache[theme] = canvas;
  return canvas;
}

/** Пыльца: жёлтые короткие ленты у парков (общие правила ядро/ореол). */
export function drawPollenRibbons(
  ctx: CanvasRenderingContext2D,
  groups: ReadonlyArray<{
    ribbons: readonly WindRibbon[];
    anchorX: number;
    anchorY: number;
  }>,
  theme: Theme,
  bearingDeg: number,
  timeSec: number,
  speedPx: number,
  opacity: number,
): number {
  if (opacity <= 0.01 || groups.length === 0) return 0;
  const sprite = pollenSprite(theme);
  if (!sprite) return 0;
  let drawn = 0;
  for (const group of groups) {
    for (const ribbon of group.ribbons) {
      const band = ribbonBandPath(
        ribbon,
        bearingDeg,
        group.anchorX,
        group.anchorY,
        timeSec,
      );
      strokeBand(
        ctx,
        ribbon,
        band,
        POLLEN_CORE[theme],
        POLLEN_COLORS[theme],
        opacity,
      );
      const dots = ribbonDots(ribbon, {
        bearingDeg,
        anchorX: group.anchorX,
        anchorY: group.anchorY,
        timeSec,
        speedPx,
      });
      for (const dot of dots) {
        const halo = dot.radius * POLLEN_SPRITE_RADIUS_SCALE;
        const size = halo * 2;
        ctx.globalAlpha = dot.alpha * opacity;
        ctx.drawImage(sprite, dot.x - halo, dot.y - halo, size, size);
        drawn += 1;
      }
    }
  }
  ctx.globalAlpha = 1;
  return drawn;
}
