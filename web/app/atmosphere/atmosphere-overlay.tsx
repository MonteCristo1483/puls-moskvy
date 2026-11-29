"use client";

// «Атмосфера»: ленты ветра, осадки, туман, пыль и пыльца на одном canvas 2D.
// Canvas на весь экран, клики не ловит, под панелями (z-index как у
// `.sky-twilight`). Данные — из общего стека погоды (`context.weather`),
// поэтому своего запроса нет: пока снимка нет, канваса нет вообще (S9).
//
// Состояние неба (skyState по weather_code) добавляет к лентам осадки:
// дождь — штрихи по ветру, снег — мягкие снежинки, туман — крупные клочья.
// Переходы только прозрачностью, 350 мс; в дождь и снег ленты гаснут до 0,3,
// в туман — до нуля.
//
// Пыль строек приходит из общего store (`dust-store`): её публикует слой
// «Тени и пыль». Пыльца — жёлтые короткие ленты у парков (POI), апрель–сентябрь.
//
// Анимация — requestAnimationFrame; на скрытой вкладке rAF останавливается, а
// при `prefers-reduced-motion: reduce` рисуется один статичный кадр без rAF.
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { LayerContext } from "../layers/contract";
import {
  DUST_COLORS,
  dustTrail,
  nearestDustSpots,
  type DustTrail,
} from "./dust";
import { dustStore, type DustHotspot } from "./dust-store";
import {
  POLLEN_COLORS,
  POLLEN_MAX_SOURCES,
  createPollenRibbon,
  isPollenSeason,
  pollenEnabled,
  pollenMonth,
} from "./pollen";
import {
  advanceFog,
  advanceRain,
  advanceSnow,
  createFog,
  createRain,
  createSnow,
  rainCount,
  rainSpeedPx,
  snowCount,
  snowSpeedPx,
  type FogPuff,
  type RainDrop,
  type SnowFlake,
} from "./precip";
import {
  clearAtmosphere,
  drawFog,
  drawPollenRibbons,
  drawRain,
  drawRibbons,
  drawSnow,
  drawTrails,
} from "./render";
import {
  FOG_COLOR,
  hasPrecipitation,
  RAIN_COLOR,
  SKY_TRANSITION_MS,
  skyState,
  STREAM_OPACITY,
  type SkyKind,
} from "./sky";
import {
  createRibbons,
  seededRandom,
  streamParticleTotal,
  streamRandom,
  type WindRibbon,
} from "./streams";
import type { Trail } from "./trail";
import {
  flightBearingDeg,
  streamCount,
  streamSpeedPx,
} from "./wind";

/** Потолок devicePixelRatio: на 3x канвас в 9 раз дороже, а разницы не видно. */
const MAX_DPR = 2;
/** Вкладка могла провиснуть — не телепортируем ленты через полэкрана. */
const MAX_FRAME_DT = 0.05;
/** Seed шлейфов пыли: у каждого очага свой, картина стабильна между кадрами. */
const DUST_SEED = 907;
/** Seed пыльцевых лент: отдельный, чтобы рисунок не совпадал с пылью. */
const POLLEN_SEED = 613;
/** Источник POI/парков в стиле карты (тот же PMTiles, что у слоёв POI). */
const POI_SOURCE = "overlays";
const POI_SOURCE_LAYER = "poi";
const EMPTY_HOTSPOTS: DustHotspot[] = [];
/** Сколько раз пробуем собрать парки, пока тайлы/карта не готовы. */
const POLLEN_RETRY_LIMIT = 60;
const POLLEN_RETRY_MS = 250;

type MapInstance = NonNullable<ReturnType<LayerContext["getMap"]>>;

type PollenGroup = {
  lon: number;
  lat: number;
  ribbon: WindRibbon;
};

type Scene = {
  kind: SkyKind;
  ribbons: WindRibbon[];
  rain: RainDrop[];
  snow: SnowFlake[];
  fog: FogPuff[];
  width: number;
  height: number;
  bearingDeg: number;
  speedPx: number;
};

function moveToward(current: number, target: number, step: number): number {
  if (current < target) return Math.min(target, current + step);
  return Math.max(target, current - step);
}

export default function AtmosphereOverlay({
  context,
  streams = true,
}: {
  context: LayerContext;
  /**
   * P3.6b: ленты ветра v1. v2 их не рисует вовсе (плоский кадр и бюджет fps) —
   * по умолчанию `true`, поэтому v1 остаётся байт в байт прежним.
   */
  streams?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mapRef = useRef(context.getMap());
  mapRef.current = context.getMap();
  // Погода из общего стека слоя: подписка перерисовывает компонент, когда
  // Open-Meteo ответил или сменился час таймлайна.
  const snapshot = useSyncExternalStore(
    context.weather.subscribe,
    context.weather.get,
    () => null,
  );
  const hotspots = useSyncExternalStore(
    dustStore.subscribe,
    dustStore.get,
    () => EMPTY_HOTSPOTS,
  );
  const hotspotsRef = useRef(hotspots);
  hotspotsRef.current = hotspots;

  const values = context.weather.at(context.time.minutes) ?? snapshot;
  const windMs = values?.windSpeedMs ?? null;
  const directionFrom = values?.windDirectionDeg ?? null;
  const theme = context.theme;
  const kind = skyState(values);

  useEffect(() => {
    // Сужение типа не переживает вложенных function-деклараций (TS7), поэтому
    // фиксируем не-null ссылки один раз.
    const element = canvasRef.current;
    if (!element || windMs === null || directionFrom === null) return;
    const canvas: HTMLCanvasElement = element;
    const context2d = canvas.getContext("2d");
    if (!context2d) return;
    const ctx: CanvasRenderingContext2D = context2d;
    const windValue: number = windMs;
    const directionValue: number = directionFrom;

    /**
     * Карта может появиться после монтирования слоя: тогда ref ещё пуст, а
     * context.getMap() уже отдаёт экземпляр. Кэшируем его в ref.
     */
    function currentMap(): MapInstance | null {
      const map = mapRef.current ?? context.getMap();
      if (map) mapRef.current = map;
      return map;
    }

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let scene: Scene | null = null;
    let frameId = 0;
    let lastFrameAt = 0;
    let timeSec = 0;
    let staticMode = reducedMotion.matches;
    let drawnDots = -1;

    // Переходы «только прозрачностью»: линейно доходим до цели за 350 мс.
    // Ленты ветра в v2 выключены опцией `streams` — тогда цель 0 всегда.
    const streamTarget = streams ? STREAM_OPACITY[kind] : 0;
    let streamAlpha = streamTarget;
    let precipAlpha = hasPrecipitation(kind) ? 1 : 0;
    let fogAlpha = kind === "fog" ? 1 : 0;
    const targetStream = streamTarget;
    const targetPrecip = hasPrecipitation(kind) ? 1 : 0;
    const targetFog = kind === "fog" ? 1 : 0;

    let lastDust = -1;
    let lastStream = -1;
    let lastPollen = -1;
    let lastPollenPoints = -1;

    // Сезон пыльцы: `?month=` — оверрайд только для проверок и кадров, иначе
    // реальная московская дата (см. pollenMonth). `?pollen=0` — «кадр без
    // пыльцы» для MAD (см. pollenEnabled). Вне сезона пыльца не строится.
    const month = pollenMonth(window.location.search);
    const pollenSeason = isPollenSeason(month);
    const pollenShown = pollenSeason && pollenEnabled(window.location.search);
    const pollenGroups: PollenGroup[] = [];
    const pollenRibbonCache: Record<string, WindRibbon> = {};
    let attachedMap: MapInstance | null = null;
    // −Infinity: первые кадры страницы идут раньше, чем performance.now() > 1 с,
    // и проверка «прошла ли секунда» не должна блокировать первый сбор очагов.
    let lastPollenAttempt = Number.NEGATIVE_INFINITY;
    let pollenRetries = 0;
    const retryTimers: number[] = [];

    /** Повтор сбора очагов: тайлы и карта могут появиться позже эффекта. */
    function schedulePollenRetry() {
      if (pollenRetries >= POLLEN_RETRY_LIMIT) return;
      pollenRetries += 1;
      retryTimers.push(window.setTimeout(refreshPollenSpots, POLLEN_RETRY_MS));
    }

    /** Очаги пыльцы — точки парков из POI-слоя карты (своих данных не вводим). */
    function refreshPollenSpots() {
      if (!pollenShown) return;
      attachPollenListeners();
      const map = currentMap();
      if (!map) {
        schedulePollenRetry();
        return;
      }
      let features: Array<{
        properties?: { type?: string } | null;
        geometry?: { type: string; coordinates?: unknown };
      }> = [];
      try {
        features = map.querySourceFeatures(POI_SOURCE, {
          sourceLayer: POI_SOURCE_LAYER,
        }) as never;
      } catch {
        schedulePollenRetry();
        return;
      }
      const seen: Record<string, true> = {};
      const next: PollenGroup[] = [];
      const diagonal = scene ? Math.hypot(scene.width, scene.height) : 0;
      for (const feature of features) {
        if (feature.properties?.type !== "park") continue;
        const geometry = feature.geometry;
        if (!geometry || geometry.type !== "Point") continue;
        const coordinates = geometry.coordinates as [number, number];
        const key = `${coordinates[0].toFixed(5)},${coordinates[1].toFixed(5)}`;
        if (seen[key]) continue;
        seen[key] = true;
        if (!pollenRibbonCache[key] && diagonal > 0) {
          pollenRibbonCache[key] = createPollenRibbon({
            diagonal,
            rand: seededRandom(POLLEN_SEED + next.length * 89),
          });
        }
        const ribbon = pollenRibbonCache[key];
        if (ribbon) {
          next.push({ lon: coordinates[0], lat: coordinates[1], ribbon });
        }
      }
      pollenGroups.length = 0;
      pollenGroups.push(...next);
      // Тайлы парков могут догружаться после первого кадра: повторяем попытку,
      // иначе в reduce-режиме (один статичный кадр) пыльца не появится вовсе.
      if (pollenGroups.length === 0) schedulePollenRetry();
      if (staticMode) draw();
    }

    function attachPollenListeners() {
      const map = currentMap();
      if (!map || attachedMap === map) return;
      if (attachedMap) {
        attachedMap.off("idle", refreshPollenSpots);
        attachedMap.off("moveend", refreshPollenSpots);
      }
      map.on("idle", refreshPollenSpots);
      map.on("moveend", refreshPollenSpots);
      attachedMap = map;
    }

    function maybeRefreshPollen() {
      if (!pollenShown) return;
      const now = performance.now();
      if (pollenGroups.length > 0 || now - lastPollenAttempt < 1000) return;
      lastPollenAttempt = now;
      attachPollenListeners();
      refreshPollenSpots();
    }

    function projectDustTrails(): DustTrail[] {
      const map = currentMap();
      const spots = hotspotsRef.current;
      if (!map || spots.length === 0 || !scene) return [];
      const width = scene.width;
      const height = scene.height;
      const projected: Array<{ x: number; y: number; distance: number }> = [];
      for (const spot of spots) {
        let point: { x: number; y: number };
        try {
          point = map.project([spot.lon, spot.lat]);
        } catch {
          continue;
        }
        if (
          point.x < -60 ||
          point.x > width + 60 ||
          point.y < -60 ||
          point.y > height + 60
        ) {
          continue;
        }
        projected.push({
          x: point.x,
          y: point.y,
          distance: Math.hypot(point.x - width / 2, point.y - height / 2),
        });
      }
      // Больше шести очагов — каша: берём ближайшие к центру кадра.
      const nearest = nearestDustSpots(projected, width / 2, height / 2);
      return nearest.map((spot, index) =>
        dustTrail({
          x: spot.x,
          y: spot.y,
          windDirectionFrom: directionValue,
          rand: seededRandom(DUST_SEED + index * 97),
          timeSec,
        }),
      );
    }

    /** Пыльцевые ленты: парки в кадре, не больше пяти ближайших к центру. */
    function projectPollenGroups(): Array<{
      ribbons: WindRibbon[];
      anchorX: number;
      anchorY: number;
    }> {
      if (!pollenShown || pollenGroups.length === 0 || !scene) return [];
      const map = currentMap();
      if (!map) return [];
      const width = scene.width;
      const height = scene.height;
      const projected: Array<{
        x: number;
        y: number;
        distance: number;
        group: PollenGroup;
      }> = [];
      for (const group of pollenGroups) {
        let point: { x: number; y: number };
        try {
          point = map.project([group.lon, group.lat]);
        } catch {
          continue;
        }
        if (
          point.x < -40 ||
          point.x > width + 40 ||
          point.y < -40 ||
          point.y > height + 40
        ) {
          continue;
        }
        projected.push({
          x: point.x,
          y: point.y,
          distance: Math.hypot(point.x - width / 2, point.y - height / 2),
          group,
        });
      }
      projected.sort((a, b) => a.distance - b.distance);
      return projected.slice(0, POLLEN_MAX_SOURCES).map((entry) => ({
        ribbons: [entry.group.ribbon],
        anchorX: entry.x,
        anchorY: entry.y,
      }));
    }

    function draw() {
      if (!scene) return;
      clearAtmosphere(ctx, scene.width, scene.height);
      const dots = drawRibbons({
        ctx,
        ribbons: scene.ribbons,
        theme,
        bearingDeg: scene.bearingDeg,
        anchorX: scene.width / 2,
        anchorY: scene.height / 2,
        timeSec,
        speedPx: scene.speedPx,
        opacity: streamAlpha,
      });
      if (scene.kind === "rain") {
        drawRain(
          ctx,
          scene.rain,
          scene.bearingDeg,
          RAIN_COLOR[theme],
          precipAlpha,
        );
      } else if (scene.kind === "snow") {
        drawSnow(ctx, scene.snow, precipAlpha, timeSec);
      } else if (scene.kind === "fog") {
        drawFog(
          ctx,
          scene.fog,
          FOG_COLOR[theme],
          fogAlpha,
          scene.width,
          scene.height,
        );
      }

      const dustTrails = projectDustTrails();
      drawTrails(ctx, dustTrails, DUST_COLORS[theme], 1);

      // Пыльца — жёлтые короткие ленты у парков, поверх пыли.
      maybeRefreshPollen();
      const pollen = projectPollenGroups();
      const pollenDots = drawPollenRibbons(
        ctx,
        pollen,
        theme,
        scene.bearingDeg,
        timeSec,
        scene.speedPx,
        pollenShown ? 1 : 0,
      );

      // Атрибуты меняются только при заметном изменении: не дёргаем DOM кадр.
      if (dots !== drawnDots) {
        drawnDots = dots;
        canvas.dataset.atmosphereDots = String(dots);
      }
      if (dustTrails.length !== lastDust) {
        lastDust = dustTrails.length;
        canvas.dataset.atmosphereDust = String(dustTrails.length);
      }
      if (pollen.length !== lastPollen) {
        lastPollen = pollen.length;
        canvas.dataset.atmospherePollen = String(pollen.length);
      }
      if (pollenDots !== lastPollenPoints) {
        lastPollenPoints = pollenDots;
        canvas.dataset.atmospherePollenPoints = String(pollenDots);
      }
      const streamRounded = Math.round(streamAlpha * 100);
      if (streamRounded !== lastStream) {
        lastStream = streamRounded;
        canvas.dataset.atmosphereStreamOpacity = (streamRounded / 100).toFixed(2);
      }
    }

    /** Размер canvas под экран и новая сцена: ленты, осадки, туман. */
    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const width = Math.max(1, Math.round(window.innerWidth));
      const height = Math.max(1, Math.round(window.innerHeight));
      const bitmapWidth = Math.round(width * dpr);
      const bitmapHeight = Math.round(height * dpr);
      if (canvas.width !== bitmapWidth) canvas.width = bitmapWidth;
      if (canvas.height !== bitmapHeight) canvas.height = bitmapHeight;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const bearingDeg = flightBearingDeg(directionValue);
      const speedPx = streamSpeedPx(windValue);
      // Без лент ветра (v2) их не создаём: 0 частиц — 0 работы в кадре.
      const count = streams ? streamCount(windValue) : 0;
      scene = {
        kind,
        ribbons: streams
          ? createRibbons({
              count,
              width,
              height,
              bearingDeg,
              rand: streamRandom(count),
            })
          : [],
        rain:
          kind === "rain"
            ? createRain({
                width,
                height,
                bearingDeg,
                windMs: windValue,
                rand: seededRandom(211),
              })
            : [],
        snow:
          kind === "snow"
            ? createSnow({ width, height, rand: seededRandom(307) })
            : [],
        fog:
          kind === "fog"
            ? createFog({ width, height, rand: seededRandom(401) })
            : [],
        width,
        height,
        bearingDeg,
        speedPx,
      };
      // Пыльцевые ленты пересобираем под новый размер экрана.
      for (const key of Object.keys(pollenRibbonCache)) {
        delete pollenRibbonCache[key];
      }
      pollenGroups.length = 0;
      canvas.dataset.atmosphereParticles = String(
        streamParticleTotal(scene.ribbons),
      );
      canvas.dataset.atmosphereStreams = String(count);
      canvas.dataset.atmosphereSky = kind;
      canvas.dataset.atmospherePrecip = String(
        kind === "rain"
          ? rainCount(width, height)
          : kind === "snow"
            ? snowCount(width, height)
            : 0,
      );
      const fogMax =
        kind === "fog" && scene.fog.length > 0
          ? Math.max(...scene.fog.map((puff) => puff.alpha))
          : 0;
      canvas.dataset.atmosphereFogAlpha = fogMax.toFixed(2);
      canvas.dataset.atmosphereFogPuffs = String(
        kind === "fog" ? scene.fog.length : 0,
      );
      canvas.dataset.atmosphereDustColor = DUST_COLORS[theme];
      canvas.dataset.atmospherePollenColor = POLLEN_COLORS[theme];
      canvas.dataset.atmospherePollenSeason = pollenSeason ? "1" : "0";
      canvas.dataset.atmospherePollenMonth = String(month);
      if (kind === "rain") {
        canvas.dataset.atmosphereRainSpeed = String(
          Math.round(rainSpeedPx(windValue, 1)),
        );
        canvas.dataset.atmosphereRainBearing = bearingDeg.toFixed(2);
      } else {
        delete canvas.dataset.atmosphereRainSpeed;
        delete canvas.dataset.atmosphereRainBearing;
      }
      if (kind === "snow") {
        canvas.dataset.atmosphereSnowSpeed = String(
          Math.round(snowSpeedPx(1)),
        );
      } else {
        delete canvas.dataset.atmosphereSnowSpeed;
      }
      // При reduce движение выключено: после смены размера кадр перерисовываем
      // сразу, без кадрового цикла.
      if (staticMode) draw();
    }

    function schedule() {
      if (frameId || staticMode || document.hidden) return;
      frameId = window.requestAnimationFrame(frame);
    }

    function stop() {
      if (frameId) window.cancelAnimationFrame(frameId);
      frameId = 0;
    }

    function frame(now: number) {
      frameId = 0;
      if (!scene) return;
      const dt = lastFrameAt
        ? Math.min(MAX_FRAME_DT, (now - lastFrameAt) / 1000)
        : 0;
      lastFrameAt = now;
      timeSec += dt;
      if (scene.kind === "rain") {
        advanceRain(
          scene.rain,
          dt,
          scene.width,
          scene.height,
          scene.bearingDeg,
        );
      } else if (scene.kind === "snow") {
        advanceSnow(scene.snow, dt, scene.height);
      } else if (scene.kind === "fog") {
        advanceFog(scene.fog, dt, scene.bearingDeg, scene.width, scene.height);
      }
      // Переходы — только прозрачностью, ровно за SKY_TRANSITION_MS.
      const step = (dt * 1000) / SKY_TRANSITION_MS;
      streamAlpha = moveToward(streamAlpha, targetStream, step);
      precipAlpha = moveToward(precipAlpha, targetPrecip, step);
      fogAlpha = moveToward(fogAlpha, targetFog, step);
      draw();
      schedule();
    }

    function onVisibilityChange() {
      if (document.hidden) {
        stop();
        return;
      }
      // Возврат на вкладку: не считаем паузу временем полёта.
      lastFrameAt = 0;
      schedule();
    }

    function onReducedMotionChange() {
      staticMode = reducedMotion.matches;
      stop();
      canvas.dataset.atmosphereMotion = staticMode ? "static" : "animated";
      if (staticMode) {
        streamAlpha = targetStream;
        precipAlpha = targetPrecip;
        fogAlpha = targetFog;
        lastFrameAt = 0;
        draw();
      } else {
        schedule();
      }
    }

    resize();
    canvas.dataset.atmosphereMotion = staticMode ? "static" : "animated";
    // Первый кадр рисуем сразу: при reduce он же и единственный.
    draw();
    schedule();

    // Парки догружаются тайлами: очаги пыльцы обновляются на простое и после
    // движения камеры; привязка — ленивая (карта может появиться позже).
    attachPollenListeners();

    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", onVisibilityChange);
    reducedMotion.addEventListener("change", onReducedMotionChange);
    return () => {
      stop();
      for (const timer of retryTimers) window.clearTimeout(timer);
      if (attachedMap) {
        attachedMap.off("idle", refreshPollenSpots);
        attachedMap.off("moveend", refreshPollenSpots);
      }
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      reducedMotion.removeEventListener("change", onReducedMotionChange);
    };
    // Смена силы/направления ветра, темы и состояния неба пересобирает сцену.
  }, [windMs, directionFrom, theme, kind]);

  // Нет данных — нет частиц: слой не рисует пустую анимацию (S9).
  if (values === null || windMs === null || directionFrom === null) return null;

  const bearing = flightBearingDeg(directionFrom);
  return (
    <canvas
      ref={canvasRef}
      data-atmosphere="1"
      data-atmosphere-sky={kind}
      data-atmosphere-wind={windMs.toFixed(2)}
      data-atmosphere-bearing={bearing.toFixed(2)}
      data-atmosphere-streams={String(streamCount(windMs))}
      data-atmosphere-theme={theme}
      aria-hidden
      className="atmosphere-flow"
    />
  );
}
