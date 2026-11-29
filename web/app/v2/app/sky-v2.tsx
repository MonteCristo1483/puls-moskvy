"use client";

// ── P3.6b · /v2/app · ПОГОДА ОВЕРЛЕЕМ ───────────────────────────────────────
//
// Одна сцена, четыре состояния: ясно / дождь / снег / туман. Рисует тот же
// canvas-оверлей, что в v1 (`atmosphere/atmosphere-overlay.tsx`) — он уже умеет
// все четыре ветки, поэтому новых слоёв нет, есть только монтаж в v2 и режим
// «на кадр»:
//   · `?sky=off`   — по умолчанию: оверлея нет вовсе, кадр байт в байт прежний
//                    (201 существующий тест не может покраснеть от погоды);
//   · `?sky=auto`  — реальная погода Москвы из общего стека (WMO-код + T:
//                    одна и та же морось при −3 °C — снег, см. `atmosphere/sky.ts`);
//   · `?sky=clear|rain|snow|fog` — принудительное состояние для кадров и e2e:
//                    данные сети не нужны, поэтому кадр детерминирован.
//
// Ленты ветра v1 (`streams`) в v2 не рисуются: это другая графика (лазурные
// струи) и лишние 4×180–260 точек в кадре. Осадки и туман остаются.
import { useMemo } from "react";
import AtmosphereOverlay from "../../atmosphere/atmosphere-overlay";
import { skyState, type SkyKind } from "../../atmosphere/sky";
import type { LayerContext, LayerWeather } from "../../layers/contract";
import type { WeatherSnapshot, WeatherValues } from "../../live-weather";
import { useEffect, useState } from "react";

/** Режим кадра: выключено, из данных или принудительно. */
export type SkyMode = "off" | "auto" | SkyKind;

const FORCED: readonly SkyKind[] = ["clear", "rain", "snow", "fog"];

/** Код WMO и температура под каждое состояние — только для кадров и e2e. */
const PRESET: Record<SkyKind, { weatherCode: number; temperatureC: number }> = {
  clear: { weatherCode: 0, temperatureC: -2 },
  rain: { weatherCode: 61, temperatureC: 4 },
  // 73 — снегопад средней интенсивности; T < 1 °C, чтобы не стать дождём.
  snow: { weatherCode: 73, temperatureC: -6 },
  fog: { weatherCode: 45, temperatureC: 0 },
};

/**
 * Ветер для принудительного кадра. Оверлей молчит без скорости и направления
 * (они задают наклон и длину штрихов), поэтому в пресете они есть всегда.
 * Скорость — лёгкий ветер 2 м/с: длина штриха дождя растёт от неё
 * (`rainStreakLengthPx`), и на бумажной карте сильный ветер читался как
 * синяя «статика», а не дождь.
 */
const FORCED_WIND = {
  windSpeedMs: 2,
  windDirectionDeg: 240,
  precipitationMm: 1,
} as const;

/** Стек погоды с одним заранее известным снимком. */
function forcedWeather(kind: SkyKind): LayerWeather {
  const values: WeatherValues = { ...PRESET[kind], ...FORCED_WIND };
  const snapshot: WeatherSnapshot = { ...values, time: "2026-11-29T12:00", hours: [] };
  return {
    get: () => snapshot,
    at: () => snapshot,
    subscribe: () => () => {},
  };
}

/** SSR-safe чтение флага: `?sky=off|auto|clear|rain|snow|fog`, по умолчанию off. */
export function useSkyMode(): SkyMode {
  const [mode, setMode] = useState<SkyMode>("off");
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("sky");
    if (raw === "auto") setMode("auto");
    else if (raw && (FORCED as readonly string[]).includes(raw)) setMode(raw as SkyKind);
  }, []);
  return mode;
}

/**
 * Оверлей погоды для v2. `data-v2-sky` отдаёт фактическое состояние — по нему
 * e2e отличает «дождь нарисован» от «кадр пустой», не читая пиксели наугад.
 */
export function SkyOverlay({ context, mode }: { context: LayerContext; mode: SkyMode }) {
  const forced = mode !== "off" && mode !== "auto" ? (mode as SkyKind) : null;
  const weather = useMemo(
    () => (forced ? forcedWeather(forced) : context.weather),
    [forced, context.weather],
  );
  const values = weather.at(context.time.minutes) ?? weather.get();
  const kind: SkyKind = forced ?? skyState(values);
  const scoped = useMemo<LayerContext>(() => ({ ...context, weather }), [context, weather]);
  return (
    <div className="contents" data-v2-sky={kind}>
      <AtmosphereOverlay context={scoped} streams={false} />
    </div>
  );
}
