"use client";

// ── Блок 3 · /v2/app · ДАННЫЕ ОСТРОВОВ ─────────────────────────────────────
//
// Подписки на общие сторы слоёв (погода, работы, факты). Только чтение: писать
// в сторы — дело самих слоёв. Работы в острове НЕ грузим сами: `works.geojson`
// весит 4,5 МБ и тянется слоем, когда он включён. До загрузки число — 4109
// (набор 2855 «действующие ордера»).

import { useSyncExternalStore } from "react";
import { factsStore, initialFacts } from "../../layers/facts-store";
import { weatherStore } from "../../layers/weather-store";
import { initialWorks, worksStore } from "../../layers/works-store";
import type { WeatherSnapshot } from "../../live-weather";

/** Число объектов до загрузки `works.geojson` (набор 2855). */
export const WORKS_FALLBACK_COUNT = 4109;

export function useWeatherSnapshot(): WeatherSnapshot | null {
  return useSyncExternalStore(
    (onChange) => weatherStore.subscribe(() => onChange()),
    weatherStore.get,
    () => null,
  );
}

export function useWorksState() {
  return useSyncExternalStore(
    worksStore.subscribe,
    worksStore.get,
    () => initialWorks,
  );
}

export function useFacts() {
  return useSyncExternalStore(
    factsStore.subscribe,
    factsStore.get,
    () => initialFacts,
  );
}

/** «+14°» / «-3°» / «0°» — знак только у положительных, как на табло. */
export function signedTemp(celsius: number): string {
  const rounded = Math.round(celsius);
  return `${rounded > 0 ? "+" : ""}${rounded}°`;
}
