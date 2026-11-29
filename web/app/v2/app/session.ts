"use client";

// ── P3.1b · /v2/app · СЕССИЯ ЭКРАНА ──────────────────────────────────────────
//
// КОПИЯ нужной части v1 `app/map.tsx` (v1 заморожен, поэтому не экспорт и не
// рефакторинг: код именно скопирован сюда). Здесь живёт состояние первого
// экрана v2: выбранный дом, час таймлайна (`?t=HH:MM`), видимость слоёв
// (`?work=` включает «Стройки и работы»), результаты поиска, служебные
// сообщения и провод к НАСТОЯЩЕМУ движку v1 `map/engine.ts`.
//
// Тема карты принудительно `light`: тёмный чром экрана сделан токенами
// `design/skin-v2.css`, а не темой карты. Поэтому сумерек, `?theme=` и
// переключения палитры движка здесь нет — тема одна на все состояния.
//
// Модуль-копия v1-хелперов (часы МСК, `?t=`) — сознательная дубликация ~30
// строк: импорт `timeline.tsx`/`solar.ts` втянул бы в чанк маршрута целые
// компоненты, которых на этом экране нет.

import { useEffect, useRef, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import * as maplibregl from "maplibre-gl";
import type { BuildingBreakdown, SelectedBuilding } from "../../building-sheet";
import type { LayerKey, Visibility } from "../../layers-panel";
import type { SearchItem } from "../../search-box";
import type { Theme } from "../../theme";
import { mountMap } from "../../map/engine";
import type { BuildingRoutes, FlatRoutes, IsoGeometry } from "../../map/tiles";
import { readCamera } from "./camera-v2";
import { V2_MAP_LIGHT, readFacadeTone, v2Palette } from "./palette-v2";
import type { V2Tone } from "./palette-v2";
import type { Scene3dHandle, Scene3dPick } from "../../v3d/scene3d";
import { V2_SKIN } from "./skin-v2";

// ── Корень сайта и адаптер URL данных ──────────────────────────────────────
//
// ВАЖНО: движок v1 строит пути к данным относительно СТРАНИЦЫ (`data/…`,
// `live/…`, `new URL(…, window.location.href)`), потому что в v1 страница
// живёт в корне подпапки Pages. Наш маршрут вложен (/v2/app/), и те же пути
// уехали бы в /v2/app/data/… — карта не поднялась бы. Поэтому здесь, до
// старта движка, стоит узкий адаптер: он возвращает такие запросы к корню
// сайта. Движок и его файлы не тронуты — это совместимость маршрута, а не
// правка v1. Затрагивает только пути `data/`, `live/` и `/v2/app/` этой
// страницы; внешние запросы (Open-Meteo) и чанки Next идут как есть.
const SITE_ROOT = "/puls-moskvy";
const ROUTE_SEGMENT = "/v2/app/";
const ROUTE_PREFIX = `${SITE_ROOT}${ROUTE_SEGMENT}`;

function normalizeAssetUrl(raw: string): string {
  if (raw.startsWith("data/") || raw.startsWith("live/")) {
    return `${SITE_ROOT}/${raw}`;
  }
  if (raw.includes(ROUTE_PREFIX)) {
    return raw.replace(ROUTE_PREFIX, `${SITE_ROOT}/`);
  }
  return raw;
}

if (typeof window !== "undefined") {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = function fetchFromSiteRoot(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    if (typeof input === "string") {
      return nativeFetch(normalizeAssetUrl(input), init);
    }
    if (input instanceof URL) {
      return nativeFetch(normalizeAssetUrl(input.href), init);
    }
    return nativeFetch(input, init);
  };
}

// Воркер maplibre отдаём статикой из public/ — bundlers не резолвят его
// динамический URL (Turbopack и webpack одинаково). Копия v1 map.tsx:30–43,
// но путь от корня сайта: вложенный маршрут иначе искал бы воркер у себя.
maplibregl.setWorkerUrl(`${SITE_ROOT}/maplibre-gl-worker.mjs`);

if (typeof window !== "undefined") {
  const mobile =
    window.matchMedia("(pointer: coarse)").matches ||
    window.innerWidth < 768 ||
    window.devicePixelRatio >= 2;
  maplibregl.setWorkerCount(
    mobile ? 2 : Math.min(4, navigator.hardwareConcurrency || 1),
  );
}

/** Минут в сутках: шкала таймлайна и разбор `?t=` живут в этих единицах. */
export const MINUTES_PER_DAY = 1440;

/** Московские минуты от полуночи (МСК = UTC+3, перехода на летнее время нет). */
export function moscowMinutes(ms: number): number {
  const minutes = Math.floor(ms / 60_000) + 180;
  return ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

/** «19:00» — как `formatClock` v1: две цифры, двоеточие. */
export function formatClock(minutes: number): string {
  const clamped = Math.max(0, Math.min(MINUTES_PER_DAY - 1, Math.round(minutes)));
  const hours = Math.floor(clamped / 60);
  const mins = clamped % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

/** Разбор `HH:MM` (0–23:00–59): null — формат чужой, значит живой режим. */
export function parseClockParam(raw: string | null): number | null {
  if (raw === null) return null;
  const match = /^([0-9]{1,2}):([0-9]{2})$/.exec(raw.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (hours < 0 || hours > 23 || mins < 0 || mins > 59) return null;
  return hours * 60 + mins;
}

/** Выбранное время из `?t=HH:MM`; null — параметра нет (живой режим). */
export function readTimelineParam(search: string): number | null {
  return parseClockParam(new URLSearchParams(search).get("t"));
}

/**
 * Записать выбор в URL через `history.replaceState`: без перезагрузки,
 * без новой записи в истории. `null` — убрать параметр («Сейчас»).
 * Остальные параметры (`building`, `work`) сохраняются.
 */
export function writeTimelineParam(minutes: number | null): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const params = new URLSearchParams(url.search);
  if (minutes === null) params.delete("t");
  else params.set("t", formatClock(minutes));
  // Двоеточие в query разрешено — в ссылке нужен читаемый `?t=19:00`.
  url.search = params.toString().replace(/%3A/gi, ":");
  if (url.href === window.location.href) return;
  window.history.replaceState(null, "", url);
}

/** `?work=` — deep link объекта работ; включает слой работ (как v1). */
export function readWorkParam(search: string): string | null {
  const raw = new URLSearchParams(search).get("work");
  if (raw === null) return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

// ── P3.6c · флаг 3D-сцены ───────────────────────────────────────────────────
//
// `?scene=3d` монтирует в `.v2app-canvas` сцену Three.js вместо MapLibre.
// Флаг читается ТОЛЬКО эффектом на клиенте (SSR-безопасно, как `usePlateMode`):
// при выключенном флаге не создаётся ни узел сцены, ни листенер, ни чанк —
// MapLibre поднимается ровно как раньше.

/** Режим сцены маршрута: `map` — MapLibre (дефолт), `3d` — Three.js. */
export type V2SceneMode = "map" | "3d";

/** `?scene=3d` — сцена; пусто/чужое значение — прежний MapLibre. */
export function readSceneParam(search: string): V2SceneMode {
  return new URLSearchParams(search).get("scene") === "3d" ? "3d" : "map";
}

/** `?debug=1` — HUD сцены с fps/кадром (только для 3D-сцены). */
export function readDebugParam(search: string): boolean {
  return new URLSearchParams(search).get("debug") === "1";
}

// ── P3.6 · тон «стена/крыша» и фасадные окна ────────────────────────────────
//
// `?tone=soft|hard` — вариант плоской краски объёма (палитра, не новый слой);
// `?windows=off|near` — окна на ближних фасадах. По умолчанию: `soft` и `near`
// (превью-маршрут показывает окна), поэтому адрес без параметров — это кадр
// задания. Обa флага только у v2; движок v1 о них не знает.

/** Режим окон: `near` — слой `buildings-facade`, `off` — слоя нет. */
export type V2WindowsMode = "near" | "off";

/** `?windows=off` выключает окна; пустое/чужое значение — `near`. */
export function readWindowsMode(search: string): V2WindowsMode {
  return new URLSearchParams(search).get("windows") === "off" ? "off" : "near";
}

/**
 * Тон из URL для DOM-легенды. Отдельный хук, а не поле сессии: палитра движку
 * передаётся при монтировании, а легенда перерисовывается на том же значении.
 */
export function useFacadeTone(): V2Tone {
  const [tone, setTone] = useState<V2Tone>("soft");
  useEffect(() => {
    setTone(readFacadeTone(window.location.search));
  }, []);
  return tone;
}

/**
 * Видимость чипов v2 — копия значений `DEFAULT_VISIBILITY` v1 (v1
 * `layers-panel.tsx`: дефолты реестра + городовые чипы движка). Тип берём из
 * v1, чтобы набор ключей не разошёлся.
 */
export const V2_DEFAULT_VISIBILITY: Visibility = {
  weather: true,
  // v1: тени — тяжёлый слой (пересчёт по кадру), работы — 4109 объектов.
  shadows: false,
  works: false,
  routes: false,
  schools: true,
  kindergartens: true,
  parks: true,
  metro: true,
  shops: false,
  redzones: true,
};

export type NonHomeNotice = {
  point: [number, number];
  status: "idle" | "loading" | "error" | "far";
};

export type V2Session = {
  containerRef: RefObject<HTMLDivElement | null>;
  selected: SelectedBuilding | null;
  visible: Visibility;
  clockMinutes: number | null;
  nowMinutes: number | null;
  searchItems: SearchItem[];
  deepLinkError: string | null;
  notice: string | null;
  nonHomeNotice: NonHomeNotice | null;
  fatalError: string | null;
  toggleLayer: (key: LayerKey) => void;
  changeClockMinutes: (next: number | null) => void;
  deselectRef: RefObject<(() => void) | null>;
  selectRef: RefObject<((id: number) => void) | null>;
  loadSearchIndexRef: RefObject<(() => Promise<void>) | null>;
  findNearestHomeRef: RefObject<((point: [number, number]) => Promise<void>) | null>;
  clearDeepLinkError: () => void;
};

export function useV2Session(): V2Session {
  const containerRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<SelectedBuilding | null>(null);
  const [visible, setVisible] = useState<Visibility>(V2_DEFAULT_VISIBILITY);
  // S4: выбранный час таймлайна (минуты от полуночи, МСК) или null — «сейчас».
  // Живёт в URL (`?t=HH:MM`); читаем в эффекте ниже (на сервере window нет).
  const [clockMinutes, setClockMinutes] = useState<number | null>(null);
  const [nowMinutes, setNowMinutes] = useState<number | null>(null);
  const [searchItems, setSearchItems] = useState<SearchItem[]>([]);
  const [deepLinkError, setDeepLinkError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [nonHomeNotice, setNonHomeNotice] = useState<NonHomeNotice | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);
  // Заставки на экране v2 нет, но движок её ждёт в контексте.
  const [, setSplash] = useState<"show" | "fade" | "gone">("gone");

  const deselectRef = useRef<(() => void) | null>(null);
  const selectRef = useRef<((id: number) => void) | null>(null);
  const loadSearchIndexRef = useRef<(() => Promise<void>) | null>(null);
  const findNearestHomeRef = useRef<((point: [number, number]) => Promise<void>) | null>(
    null,
  );
  /** Последний тап по дому в 3D-сцене: чтобы карточка не искала дом повторно. */
  const scenePickRef = useRef<Scene3dPick | null>(null);
  const applyVisibilityRef = useRef<((v: Visibility) => void) | null>(null);
  const applyThemeRef = useRef<((t: Theme) => void) | null>(null);
  const selectedRef = useRef<SelectedBuilding | null>(null);
  const visibleRef = useRef<Visibility>(V2_DEFAULT_VISIBILITY);
  // Кэши движка: маршруты выбранного дома и микрорайонная разбивка.
  // TS7 (tsgo): глобальный `new Map()` ломается TS7009 — Record (как в v1).
  const routesRef = useRef<FlatRoutes | null>(null);
  const routesCacheRef = useRef<Record<number, FlatRoutes | null>>({});
  const routesShardCacheRef = useRef<
    Record<string, Promise<Record<string, BuildingRoutes> | null>>
  >({});
  const breakdownCacheRef = useRef<Record<number, BuildingBreakdown | null>>({});
  const districtByBuildingRef = useRef<Record<number, number>>({});
  const isoGeomRef = useRef<IsoGeometry | null>(null);
  const setIsoSourceRef = useRef<((geom: IsoGeometry | null) => void) | null>(null);
  // Тема карты одна и не меняется: движок читает её из этого ref.
  const themeRef = useRef<Theme>("light");
  const noticeTimerRef = useRef<number | null>(null);

  const updateSelected = (building: SelectedBuilding | null) => {
    selectedRef.current = building;
    setSelected(building);
  };

  const showNotice = (message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice((current) => (current === message ? null : current));
      noticeTimerRef.current = null;
    }, 4000);
  };

  // S4: состояние таймлайна — только URL (`?t=HH:MM`).
  useEffect(() => {
    setClockMinutes(readTimelineParam(window.location.search));
  }, []);

  // S7: ссылка на объект работ (?work=) включает слой «Стройки и работы»:
  // иначе deep link открыл бы карточку, а самих работ на карте не видно.
  useEffect(() => {
    if (readWorkParam(window.location.search) === null) return;
    setVisible((current) => (current.works ? current : { ...current, works: true }));
  }, []);

  useEffect(() => {
    visibleRef.current = visible;
    applyVisibilityRef.current?.(visible);
  }, [visible]);

  // Живой режим тикает раз в минуту; при выбранном часе время фиксировано.
  useEffect(() => {
    if (clockMinutes !== null) return;
    const sync = () => setNowMinutes(moscowMinutes(Date.now()));
    sync();
    const timer = window.setInterval(sync, 60_000);
    return () => window.clearInterval(timer);
  }, [clockMinutes]);

  useEffect(
    () => () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    },
    [],
  );

  // Движок карты (создание карты, слои, обработчики) — v1 `map/engine.ts`.
  // Контекст собирается при монтировании: зависимости пустые, как в v1.
  useEffect(() => {
    // P3.6: флаги кадра читаем здесь, до старта движка: палитра тона и слой
    // окон должны быть на месте в первом кадре (без пересборки стиля).
    const search = typeof window === "undefined" ? "" : window.location.search;

    // P3.6c: `?scene=3d` — вместо MapLibre в тот же контейнер монтируется
    // сцена Three.js. Движок карты в этом режиме НЕ создаётся вовсе (два
    // движка ели бы память), поэтому выбор дома идёт через свойства тайлов.
    if (readSceneParam(search) === "3d") {
      let cancelled = false;
      let destroy: (() => void) | null = null;
      void (async () => {
        try {
          const { mountScene3d } = await import("../../v3d/scene3d");
          if (cancelled || !containerRef.current) return;
          const handle = await mountScene3d(containerRef.current, {
            debug: readDebugParam(search),
            labels: true,
            // Кадр продукта — не плоский план: высота 760 м даёт объём и окна
            // (тот же ракурс, что в p2b-phone: Матросская Тишина и квартал).
            view: { height: 760, cx: 325, cz: 240 },
            onStatus: () => {
              // Статус сцены в продукте не показываем: место занято оболочкой.
            },
            onPick: (hit) => {
              if (!hit) return;
              scenePickRef.current = hit;
              // Тот же путь выбора, что у поиска и deep link.
              selectRef.current?.(hit.id);
            },
          });
          if (cancelled) {
            handle.destroy();
            return;
          }
          destroy = handle.destroy;
          // Существующий контракт выбора: AppScreen/поиск зовут selectRef(id).
          selectRef.current = (id) => {
            const hit = scenePickRef.current?.id === id ? scenePickRef.current : handle.building(id);
            if (!hit) return;
            if (hit.isHome === false) {
              showNotice("Нежилое здание. Индекс окружения считается только для жилых домов");
              return;
            }
            setDeepLinkError(null);
            updateSelected({
              id: hit.id,
              index: hit.index,
              address: hit.address,
              year: hit.year,
              // Разбивки индекса в сцене нет: в карточке её не рисуем.
              breakdown: null,
            });
          };
          deselectRef.current = () => updateSelected(null);
        } catch (error) {
          if (cancelled) return;
          const message = error instanceof Error ? error.message : String(error);
          setFatalError(`3D-сцена не поднялась: ${message}`);
        }
      })();
      return () => {
        cancelled = true;
        scenePickRef.current = null;
        selectRef.current = null;
        deselectRef.current = null;
        destroy?.();
      };
    }

    const tone = readFacadeTone(search);
    const windows = readWindowsMode(search);
    // P3.5b: ракурс кадра — FOV и наклон. Дефолт из `camera-v2.ts`,
    // `?fov=&pitch=` позволяют сравнить пары без пересборки сайта.
    const camera = readCamera(search);
    return mountMap({
        containerRef,
        selected,
        visible,
        theme: themeRef.current,
        // P3.2: язык v2 на движке v1 — палитра чертежа, белый свет без
        // светотени, объём сразу полной высотой (z12,5), кислая крыша цели.
        // Движок без этих полей работает ровно как в v1.
        // P3.6: палитра выбирается тоном из `?tone=soft|hard`.
        palette: v2Palette(tone),
        buildingGrowth: false,
        light: V2_MAP_LIGHT,
        selectedRoofColor: v2Palette(tone).selectedRoof,
        // P3.3: чернильные контуры домов, плоские стройки, выключенные
        // маршруты/изохроны и бумажные прямоугольные плашки POI.
        // P3.6: `?windows=off` не создаёт слой `buildings-facade`.
        skinV2:
          windows === "near" ? V2_SKIN : { ...V2_SKIN, facadeWindows: false },
        // P3.5b: ракурс кадра — тот же на всё время жизни карты.
        camera,
        setSearchItems,
        setDeepLinkError,
        setNotice,
        setNonHomeNotice,
        setFatalError,
        setSplash,
        deselectRef,
        selectRef,
        loadSearchIndexRef,
        findNearestHomeRef,
        applyVisibilityRef,
        applyThemeRef,
        selectedRef,
        visibleRef,
        routesRef,
        routesCacheRef,
        routesShardCacheRef,
        breakdownCacheRef,
        districtByBuildingRef,
        isoGeomRef,
        setIsoSourceRef,
        themeRef,
        updateSelected,
        showNotice,
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeClockMinutes = (next: number | null) => {
    setClockMinutes(next);
    writeTimelineParam(next);
  };

  const toggleLayer = (key: LayerKey) => {
    setVisible((current) => ({ ...current, [key]: !current[key] }));
  };

  const clearDeepLinkError = () => setDeepLinkError(null);

  return {
    containerRef,
    selected,
    visible,
    clockMinutes,
    nowMinutes,
    searchItems,
    deepLinkError,
    notice,
    nonHomeNotice,
    fatalError,
    toggleLayer,
    changeClockMinutes,
    deselectRef,
    selectRef,
    loadSearchIndexRef,
    findNearestHomeRef,
    clearDeepLinkError,
  };
}

/** Тип сеттера видимости — для компонента панели (как в v1 layers-panel). */
export type SetVisibility = Dispatch<SetStateAction<Visibility>>;
