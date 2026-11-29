"use client";

// ── P3.3 · /v2/app · ХОСТ СЛОЁВ V2 ──────────────────────────────────────────
//
// Копия `layers/host.tsx` ровно на один плагин короче: «Поток ветра» (canvas-
// атмосфера v1) в v2 не монтируется, пока его не переделают в P3.5. Копия, а
// не параметр в v1-хосте: v1 заморожен, а его `LayerHost` — часть кадра,
// который обязан остаться прежним. Остальные слои (погода, тени, работы,
// факты) подключаются тем же реестром и тем же контрактом, поэтому чипы
// «Погода и ветер» / «Стройки и работы» / «Тени и пыль» работают как раньше —
// меняется только отсутствие частиц поверх карты.
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import type { Visibility } from "../../layers-panel";
import { moscowClockMinutes } from "../../solar";
import type { Theme } from "../../theme";
import { layerAvailable } from "../../layers/availability";
import type { LayerContext, LayerPlugin } from "../../layers/contract";
import { factsStore, initialFacts } from "../../layers/facts-store";
import { LAYERS } from "../../layers/registry";
import { weatherStore } from "../../layers/weather-store";
import { SkyOverlay, type SkyMode } from "./sky-v2";

/** Плагины реестра, которых в v2 нет: canvas-атмосфера (P3.5). */
export const V2_SKIPPED_LAYERS: readonly string[] = ["atmosphere"];

/** Реестр v2: тот же порядок, что в v1, без пропущенных плагинов. */
export const V2_LAYERS: readonly LayerPlugin[] = LAYERS.filter(
  (layer) => !V2_SKIPPED_LAYERS.includes(layer.id),
);

/** Карта создаётся движком асинхронно и живёт в window.__map. */
function readMap(): MapLibreMap | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { __map?: MapLibreMap }).__map ?? null;
}

function LayerSlot({
  layer,
  context,
}: {
  layer: LayerPlugin;
  context: LayerContext;
}) {
  const contextRef = useRef(context);
  contextRef.current = context;

  useEffect(() => {
    const handle = layer.mount?.(contextRef.current);
    return () => {
      handle?.unmount();
      layer.unmount?.();
    };
  }, [layer]);

  useEffect(() => {
    layer.onTheme?.(context.theme);
  }, [layer, context.theme]);

  useEffect(() => {
    layer.onTimeChange?.(context.time.minutes);
  }, [layer, context.time.minutes]);

  useEffect(() => {
    if (!layer.onWeather) return;
    layer.onWeather(weatherStore.get());
    return weatherStore.subscribe((snapshot) => layer.onWeather?.(snapshot));
  }, [layer]);

  if (!layer.View) return null;
  return <layer.View context={context} />;
}

export default function LayerHostV2({
  visible,
  theme,
  minutes,
  sky = "off",
}: {
  visible: Visibility;
  theme: Theme;
  /** Выбранный час таймлайна, минуты от полуночи; null — живой режим. */
  minutes: number | null;
  /**
   * P3.6b: погода оверлеем. `off` (по умолчанию) — оверлея нет вовсе; `auto` —
   * из живых данных; `clear|rain|snow|fog` — принудительно, для кадров и e2e.
   */
  sky?: SkyMode;
}) {
  const context = useMemo<LayerContext>(
    () => ({
      getMap: readMap,
      theme,
      time: {
        minutes,
        nowMinutes: Math.floor(moscowClockMinutes(Date.now())),
      },
      weather: weatherStore,
      facts: factsStore,
    }),
    [theme, minutes],
  );

  const facts = useSyncExternalStore(
    factsStore.subscribe,
    factsStore.get,
    () => initialFacts,
  );

  return (
    <div className="contents">
      {V2_LAYERS.map((layer) => {
        const shown = layer.visibilityKey
          ? visible[layer.visibilityKey]
          : layer.defaultVisible;
        if (!shown) return null;
        if (!layerAvailable(layer, facts)) return null;
        return <LayerSlot key={layer.id} layer={layer} context={context} />;
      })}
      {/* P3.6b: погодный canvas-оверлей — только когда режим включён явно. */}
      {sky !== "off" ? <SkyOverlay context={context} mode={sky} /> : null}
    </div>
  );
}
