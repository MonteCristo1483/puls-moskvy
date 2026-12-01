// ── Пакет 1 · тон 3D-сцены для корня `/v2/app` ───────────────────────────────
//
// Хром v2 сейчас всегда светлый (тема карты принудительно `light`), но сцена
// живёт по Солнцу: `?t=HH:MM` двигает свет. Чтобы будущие правки цвета хрома
// могли читать тон из DOM, выставляем `data-scene-tone` на `.v2app`.
//
// Расчёт тот же, что у сцены (`lightingFor` в `v3d/terrain.ts`): ночной микс
// `night = 1 − smoothstep(duskDeg, dayDeg, высота)`, где duskDeg = −6°,
// dayDeg = +6°. Микс равен 0.5 ровно на горизонте (0°), что совпадает с
// правилом v1 `themeForTime` (высота ≤ 0° → dark). Высоту берём из общего
// `daylight.skyState` — тот же NOAA-расчёт, что у v1; three сюда не тянем,
// чтобы не втягивать 3D в чанк маршрута v2.
import { TWILIGHT_DEG, skyState } from "../../daylight";

export type SceneTone = "light" | "dark";

/** Ночной микс, начиная с которого тон тёмный (Солнце на горизонте, 0°). */
export const SCENE_TONE_NIGHT_MIX = 0.5;

export type SceneToneState = {
  tone: SceneTone;
  /** Высота Солнца, градусы (отрицательная — под горизонтом). */
  altitude: number;
  /** Ночной микс сцены 0…1 — как `night` в `lightingFor`. */
  nightMix: number;
};

/**
 * Тон сцены для минут от московской полуночи. `reference` — календарная дата,
 * как у сцены (`moscowInstantAt(minutes, Date.now())`): высота Солнца физически
 * зависит от сезона, подменять дату нельзя.
 */
export function sceneToneAt(
  minutesOfDay: number,
  reference: Date = new Date(),
): SceneToneState {
  const { altitudeDeg } = skyState(minutesOfDay, reference);
  const nightMix = nightMixFor(altitudeDeg);
  return {
    tone: nightMix >= SCENE_TONE_NIGHT_MIX ? "dark" : "light",
    altitude: altitudeDeg,
    nightMix,
  };
}

/** `1 − smoothstep(−6°, +6°)`: та же кривая, что `lightingFor` берёт из `NIGHT`. */
function nightMixFor(altitudeDeg: number): number {
  const t = (altitudeDeg + TWILIGHT_DEG) / (2 * TWILIGHT_DEG);
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - clamped * clamped * (3 - 2 * clamped);
}
