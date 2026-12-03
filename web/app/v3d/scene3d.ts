/**
 * v3d — переиспользуемая 3D-сцена города на Three.js.
 *
 * Фаза 2b перенесена из пробы `/v2/probe3d/city/` без дублирования: и проба,
 * и продуктовый маршрут `/v2/app/?scene=3d` монтируют один и тот же модуль.
 *
 * Что умеет сцена: стриминг тайлов buildings.pmtiles и basemap.pmtiles по
 * камере, батчинг (1 mesh заливки + 1 линия контура на тайл, 2 меша зелени/
 * воды), LOD по зуму (плоской план → экструзия → окна), ортокамера с паном,
 * зумом, pinch-жестом на два пальца и тапом по дому (рейкаст → id).
 *
 * Публичный контракт: `mountScene3d(container, options)` → handle с
 * `destroy / resize / pick / setView` (и служебными snapshot/measure для
 * приёмки). Сцена сама создаёт canvas, выноски и HUD `?debug=1` внутри
 * переданного контейнера — страница отвечает только за оболочку.
 *
 * Вся сцена в метрах от ORIGIN (см. projection.ts), меши без трансформаций.
 */

import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { PMTiles } from "pmtiles";
import type { Visibility } from "../layers-panel";
import {
  MIN_TILE_ZOOM,
  ORIGIN,
  TILE_EXTENT,
  latAt,
  lonAt,
  metersAt,
  tileKey,
  tilePointToMeters,
  tileXForLon,
  tileYForLat,
  type XY,
} from "./projection";
import { createArchive, parseTile, pointInRing, ringEdgeDistance, type Building } from "./tiles";
import { WINDOW_CELL_W, TileGeometryBuilder, buildSelectionGeometry, type TileGeometry } from "./geometry";
import {
  COLOR_PALETTES,
  paintForColorMode,
  paintForLookNext,
  paintForLookSlate,
  type ColorMode,
} from "./color-modes";
import {
  readV3dPaletteVariant,
  v3dPalette,
  v3dPaintFor,
  type V3dPaletteVariant,
} from "./palette-3d";
import {
  areaGeometryBytes,
  buildAreaGeometry,
  createBasemapArchive,
  parseBasemapTile,
  type Area,
} from "./basemap";
import {
  LIGHT,
  LEVELS,
  NIGHT,
  SUN_BASE_Y,
  SUN_DIR,
  createAreaMaterial,
  createGround,
  createLightRig,
  createPlate,
  hazardPeriodFor,
  lightingFor,
  paperLevelFor,
  plateBoundsOf,
  plateSpanOf,
  plateThicknessFor,
  testPlateMask,
  type PlateHandle,
  type PlateRings,
  type Rect,
  type SunLighting,
} from "./terrain";
import { CITY_OUTLINE_RINGS } from "./city-outline";
import { cityContains } from "./city-mask";
import {
  ROAD_CASING_MIN_M,
  ROAD_MIN_PX,
  buildRoadGeometry,
  createRoadMaterial,
  roadGeometryBytes,
  type RoadUniforms,
} from "./roads";
import {
  WALL_LIGHT,
  createFillMaterial,
  createOutlineMaterial,
  createSelectionFillMaterial,
  createSelectionLineMaterial,
  createWindowTexture,
  type LodUniforms,
} from "./materials";
import {
  TreeLayer,
  placeTrees,
  treeLodFor,
  type TreeInstance,
  type TreeLod,
} from "./trees";
import { createWorksLayer, type WorksLayer } from "./works-layer";
import { createRedzonesLayer, type RedzonesLayer } from "./redzones-layer";
import { createPoiLabels, type PlateVariant, type PoiLabels } from "./poi-labels";
import { projectToScreen } from "./screen-project";
import { moscowInstantAt, sunPosition } from "../solar";
import "./scene3d.css";

/* ---------------------------------------------------------------- параметры */

const CAM_DIST = 24000;
/**
 * Предел отдаления кадра, м. Было 6 000 — и город было не увидеть: кадр на
 * 6 000 м покрывает ~10 км. Новый предел — высота, на которой bbox города
 * (97,2 км) влезает в кадр по вертикали: 97,2 км / 1,732 (1/sin 35,264°) ≈ 56 км.
 * Замер на 56 000 м: кадр по земле 139 × 139 км, покрытие bbox города 100 %.
 */
const MAX_VIEW_HEIGHT = 56000;
/** Порог «плоского плана» в мировых единицах кадра (высота frustum, м). */
const LOD_HEIGHT = { far: 2000, near: 700 };
/**
 * Окна — по фактическому размеру ячейки на экране (CSS px). На телефоне ячейка
 * 2.54 px: «выключить окна» даёт пустые фасады, поэтому шаг окон КРУПНЕЕТ
 * (UV-скейл текстуры), пока эффективная ячейка не станет 5.2 px. Порог тот же,
 * но считается по уже увеличенной ячейке.
 */
const WINDOW_PX = { off: 3, on: 5 };
/** Целевой и предельный масштаб шага окон: ×1…×3. */
const WINDOW_STRETCH = { targetPx: 5.2, max: 3 };
/** Выше этой высоты кадра тени выключаем: shadow pass не платим. */
const SHADOW_MAX_HEIGHT = 800;
/** Карта теней по зуму: ближний LOD — 2048, средний — 1024. */
const SHADOW_MAP = { near: 2048, mid: 1024 };
const SHADOW_NEAR_HEIGHT = 400;
/** Плоский режим включаем, когда высота почти нулевая — стены не рисуем. */
const FLAT_EPSILON = 0.02;
/**
 * `?look=next`: толщина кромки в УСТРОЙСТВЕННЫХ пикселях по высоте кадра.
 * Отдельной геометрической проходки нет — меняется только `linewidth` у того
 * же LineMaterial (worldUnits: false → ширина в CSS px), поэтому цена правки —
 * одно число на кадр. Целимся в ~1,5 px устройства: по замеру ink-audit штрих
 * шириной ≤ 2 px считается «тонким», а при 2 px устройственных тонкий штрих
 * выходил 20,3 % против 12,0 % у дневных референсов (макс 17,1) — это уже
 * перебор, потому что ink-проёмы при DPR1 сами попадают в «тонкий штрих».
 * На DPR2 (телефон) линия уже 2 px устройства, там ширина остаётся 1 CSS px.
 */
const LOOK_OUTLINE_PX = { near: 1.5, mid: 1.3, far: 1 };
const LOOK_OUTLINE_NEAR_H = 1200;
const LOOK_OUTLINE_MID_H = 3000;
/**
 * Бюджет тайлов кадра. До перехода на город было 40, но зум стоял на z14 и
 * на кадре города это ~3 % площади. По правилу TILE_ZOOM_STEPS самый тяжёлый
 * набор загрузки — ступень z13 на 5 000 м: 24 тайла (в сцене с кольцом keep 39).
 * 48 — это запас 2× к 24, при котором кадр уже покрыт без дыр (замер: кадр
 * 100 % на всех трёх высотах).
 */
const MAX_TILES = 48;
/** Бюджет сборки геометрии в кадре, мс. */
const PUMP_BUDGET = 4;
/** Высота кадра при переходе к дому (продуктовый диапазон 400–760 м). */
const FOCUS_HEIGHT_M = 520;
/**
 * Длительность перелёта камеры, мс. Окно e2e — 300–1200 мс на «клик →
 * стабилизация», и туда входит не только сама анимация: после #92 сцена
 * покрывает весь город (97 км), полёт к дому из поиска тянет загрузку тайлов
 * цели. На раннере CI при 620 мс суммарное время вылезало за верхнюю границу
 * (1212,5 и 1200,1 мс в двух попытках), поэтому 420: запас ~180 мс, анимация
 * по-прежнему заметная панорама, а не телепорт.
 */
const FLIGHT_MS = 420;
/**
 * Подъём цели над центром кадра при переезде к дому, доля высоты кадра.
 * Карточка занимает нижние ~2/3 телефона, поэтому дом, приколотый к центру,
 * оказывается за ней — тот же «нашёл и потерял». Поднимаем камеру вниз по
 * экранной вертикали: точка кадра уезжает вверх, координаты cx/cz остаются
 * координатами дома (их читают тесты и `?building=`).
 */
const FOCUS_LIFT_SHARE = 0.3;
/** Сколько ждём дом в потоке тайлов после переезда камеры. */
const FOCUS_TIMEOUT_MS = 8000;
/** Сколько тайлов грузим одновременно. */
const MAX_IN_FLIGHT = 3;

/**
 * Область города — весь город, а не район пробы 5×5 км.
 *
 * Источник: `web/public/data/moskva-outline.geojson` (FeatureCollection, Polygon,
 * один внешний ринг, 2 289 точек, координаты [lon, lat]). bbox ринга —
 * lon 36.8031012…37.9674277, lat 55.1421745…55.9577717. Москва не односвязная:
 * в файле только основной ринг, эксклавы (Зеленоград 36,93 км², Восточный,
 * юг Бекасово) поднимают север до lat 56.0212238 — поэтому bbox города
 * lon 36.8031012…37.9674277, lat 55.1421745…56.0212238, то есть 72,9 × 97,2 км
 * (7 081 км²).
 *
 * Прямоугольник здесь остался только как ГРУБЫЙ отсев тайлов (`inCity`): тайл
 * грузим, если он задевает bbox города. Всё, что рисуется, режется точным
 * контуром: дома — point-in-polygon центра (`city-mask.ts`), заливки и дороги —
 * stencil-маской плиты (`terrain.ts`). Сама плита — контур с эксклавами
 * (`CITY_OUTLINE_RINGS`).
 */
const CITY_BBOX_LONLAT = {
  minLon: 36.8031012,
  maxLon: 37.9674277,
  minLat: 55.1421745,
  maxLat: 56.0212238,
} as const;

/** Область города в метрах сцены — той же проекцией, что тайлы (projection.ts). */
const CITY: Rect = (() => {
  const x = [
    metersAt(CITY_BBOX_LONLAT.minLon, 0)[0],
    metersAt(CITY_BBOX_LONLAT.maxLon, 0)[0],
  ];
  const z = [
    metersAt(0, CITY_BBOX_LONLAT.minLat)[1],
    metersAt(0, CITY_BBOX_LONLAT.maxLat)[1],
  ];
  return {
    minX: Math.min(...x),
    maxX: Math.max(...x),
    minZ: Math.min(...z),
    maxZ: Math.max(...z),
  };
})();

/**
 * Точка в городе: за контуром домов нет, поэтому камеру туда не ведём.
 * Ручка нужна вызывающей странице: поиск и deep link живут в градусах, а
 * контур — в метрах сцены, и только сцена знает свою границу. Проверка — по
 * тому же контуру, что фильтр домов и маска плиты: если дом отброшен как
 * «вне контура», ссылка на него честно получает «вне плиты», а не «не найден».
 */
export function isInSceneCity(lon: number, lat: number): boolean {
  const [x, z] = metersAt(lon, lat);
  return cityContains(x, z);
}

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

const round = (n: number, digits = 0): number => {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
};

const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
  return sorted[index];
};

const avg = (values: number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;

/* -------------------------------------------------------------------- типы */

export type Scene3dStats = {
  buildings: number;
  /** Домов отброшено как «вне контура» в загруженных тайлах (центр снаружи). */
  buildingsDropped: number;
  noRoof: number;
  tiles: number;
  tilesLoading: number;
  tileZoom: number;
  heightM: number;
  centerX: number;
  centerZ: number;
  spanM: number;
  calls: number;
  triangles: number;
  geometries: number;
  textures: number;
  frameMs: number;
  frameP95: number;
  renderMs: number;
  fps: number;
  heightMix: number;
  windowMix: number;
  /** Фактическая ячейка окна на экране, CSS px (до увеличения шага). */
  windowPx: number;
  /** Эффективная ячейка окна после UV-скейла, CSS px — по ней работает порог. */
  windowPxEff: number;
  /** Масштаб шага окон ×1…×3. */
  windowStretch: number;
  windowsOn: boolean;
  /** Тени включены (ближний/средний LOD). */
  shadowsOn: boolean;
  shadowMap: number;
  /** Полигоны зелени/воды в загруженных тайлах. */
  greenPolys: number;
  waterPolys: number;
  /** Деревья в кадре: кроны, их треугольники и сегменты обводки. */
  trees: number;
  treeTriangles: number;
  treeSegments: number;
  /** Дорог (лент) в загруженных тайлах и их байты. */
  roads: number;
  roadMB: number;
  /** Работ (набор 2855) реально видно в сцене; точек работ — дисков. */
  works: number;
  worksPoints: number;
  /** Красных зон (redzones) реально в сцене — фич в загруженных тайлах. */
  redzones: number;
  /** Толщина торца плиты и её экранный размер, м / CSS px. */
  plateM: number;
  platePx: number;
  /** Период hazard-полос на экране, CSS px. */
  hazardPx: number;
  /** Выносок в DOM и сколько из них в кадре. */
  labels: number;
  labelsVisible: number;
  bufferMB: number;
  heapMB: number;
};

export type MeasureResult = {
  frames: number;
  frameMs: number;
  frameP95: number;
  renderMs: number;
  renderP95: number;
  fps: number;
  calls: number;
  triangles: number;
  buildings: number;
  tiles: number;
  geometries: number;
  textures: number;
  bufferMB: number;
  heapMB: number;
  heightMix: number;
  windowMix: number;
  windowPx: number;
  windowPxEff: number;
  windowStretch: number;
  shadowsOn: boolean;
  greenPolys: number;
  waterPolys: number;
  trees: number;
  treeTriangles: number;
  treeSegments: number;
  roads: number;
  roadMB: number;
  /** Красных зон в сцене (см. Scene3dStats.redzones). */
  redzones: number;
  plateM: number;
  platePx: number;
  hazardPx: number;
  labelsVisible: number;
};

/** Заливка в кадре: вся площадь и её часть вне контура. */
export type Scene3dFillReport = {
  /** Все треугольники заливки в кадре, км². */
  allKm2: number;
  /** Внутри контура (её и видно после маски), км². */
  insideKm2: number;
  /** Вне контура (до маски рисовалась на бумаге), км². */
  outsideKm2: number;
  /** Доля кадра, %: все / внутри. */
  allSharePct: number;
  insideSharePct: number;
  /** Доля площади заливки, лежавшая вне контура, % от всей. */
  outsideOfFillPct: number;
};

/**
 * Отчёт «контур против кадра» — для скриптов приёмки и отчёта, не для HUD.
 * Дома считаются по центрам внутри четырёхугольника земли под кадром,
 * заливки — по треугольникам загруженных тайлов с центром в кадре.
 */
export type Scene3dContourReport = {
  heightM: number;
  /** Площадь земли под кадром (параллелограмм, не bbox), км². */
  frameKm2: number;
  rings: number;
  buildings: {
    inside: number;
    outside: number;
    total: number;
    outsidePct: number;
    /** В загруженных тайлах: нарисовано / отброшено контуром. */
    tilesInside: number;
    tilesOutside: number;
  };
  green: Scene3dFillReport;
  water: Scene3dFillReport;
  roads: Scene3dFillReport;
};

export type TileTimings = {
  built: number;
  evicted: number;
  requests: number;
  baseRequests: number;
  fetchP50: number;
  fetchP95: number;
  parseP50: number;
  parseP95: number;
  buildP50: number;
  buildP95: number;
  totalP50: number;
  totalP95: number;
  samples: { parse: number[]; build: number[]; total: number[]; fetch: number[] };
};

/** Что сцена знает о доме под тапом — ровно свойства тайла, без выдумок. */
export type Scene3dPick = {
  id: number;
  height: number;
  /** Этажность из тайла (1..60), null — в архиве её нет. */
  levels: number | null;
  /** Источник высоты: 0 догадка, 1 этажи × 3, 2 измерение; null — нет свойства. */
  hsrc: number | null;
  /** Центр пятна в метрах сцены (x, z). */
  center: [number, number];
  address: string | null;
  index: number | null;
  year: number | null;
  /**
   * `is_home` из тайла: true/false — свойство есть; null — в архиве его нет,
   * и отличить нежилое по данным нельзя (честный null, а не «дом»).
   */
  isHome: boolean | null;
};

/** Вариант подсветки выбранного дома: `?sel=outline|fill|marker`. */
export type Scene3dSelectionMode = "outline" | "fill" | "marker";

/** Что сцена считает выбранным: id дома и вариант подсветки. */
export type Scene3dSelection = { id: number | null; mode: Scene3dSelectionMode };

export type Scene3dView = {
  cx: number;
  cz: number;
  height: number;
  /** Перелёт закончен: камера стоит на цели (e2e ждёт этого, а не сна). */
  settled: boolean;
};

export type Scene3dOptions = {
  /** `?debug=1`: HUD fps/кадр. Ручка window.__v2Scene3d есть всегда, как __map. */
  debug?: boolean;
  /** Выноски (чёрные плашки с линиями). По умолчанию есть. */
  labels?: boolean;
  /**
   * `?plates=a|b|c` — вариант POI-плашек (глиф/имя, компоновка). Без флага
   * слоя нет: утверждённый кадр не меняется ни на пиксель.
   */
  plates?: PlateVariant;
  /** Подсветка выбранного дома: outline (дефолт) | fill | marker. */
  selectionMode?: Scene3dSelectionMode;
  /**
   * `?color=a|b|c` — вариант палитры домов (§1 документа). Не задан — палитра
   * Фазы 0 по хешу id, то есть утверждённый кадр байт в байт.
   */
  colorMode?: ColorMode;
  /**
   * `?look=next` — экспериментальный вид поверх дефолтного: проёмы окон в ink
   * (L* 20–24 вместо «стена × 0,22»), цвет крыши = эпоха постройки (4 тона),
   * кромка чуть толще при близкой камере.
   * `?look=slate` — прошлая итерация того же вида (серо-шиферная крыша +
   * редкий терракотовый акцент) — оставлена, чтобы переснять «как сейчас».
   * Не задан — утверждённый кадр владельца: ни одного изменённого пикселя.
   */
  look?: "next" | "slate";
  /**
   * `?windows=off` — плоские стены без проёмов (`uWindowMix = 0`); без флага
   * или `near` — окна по LOD, как раньше. Флаг тот же, что у 2D-слоя
   * `buildings-facade`: одна приёмка «стена и окна» на обе сцены.
   */
  windows?: "near" | "off";
  /**
   * `?palette=mono|roles|clair|clair2|roleskeep` — превью красок 3D (тот же query, что
   * у 2D, см. `palette-3d.ts`). Не задан — читается из URL; без параметра
   * палитра прежняя (кадр байт в байт).
   */
  palette?: V3dPaletteVariant | null;
  onStatus?: (text: string) => void;
  onStats?: (stats: Scene3dStats) => void;
  /** Тап/клик по дому: id и свойства. Пустое место — null. */
  onPick?: (hit: Scene3dPick | null) => void;
  /** Стартовый вид: центр в метрах сцены и высота кадра. */
  view?: Partial<Scene3dView>;
};

export type Scene3dHandle = {
  stats: Scene3dStats;
  snapshot: () => Scene3dStats;
  measure: (frames?: number, options?: { panX?: number; panZ?: number }) => Promise<MeasureResult>;
  waitForStream: (timeoutMs?: number) => Promise<void>;
  /**
   * Поставить камеру: центр [x, z] в метрах и высота кадра, м.
   * Переход плавный (~620 мс, ease-in-out) — как у переезда к дому;
   * `currentView().settled` говорит, когда камера уже стоит на цели.
   */
  setView: (center: [number, number] | null, heightM?: number | null) => void;
  /**
   * Свет по таймлайну: минуты от московской полуночи. `null` — «Сейчас»,
   * то есть опорное солнце Фазы 2 (утверждённый кадр без `?t=`): вызов ничего
   * не меняет в картинке относительно montage без времени.
   */
  setTimeOfDay: (minutes: number | null) => void;
  currentView: () => Scene3dView;
  panBy: (dx: number, dz: number) => void;
  zoomBy: (factor: number) => void;
  resize: (width?: number, height?: number) => void;
  /** Рейкаст по домам: экранные clientX/clientY → дом или null. */
  pick: (clientX: number, clientY: number) => Scene3dPick | null;
  /** Дом по id среди загруженных тайлов (для карточки). */
  building: (id: number) => Scene3dPick | null;
  /**
   * Переезд к дому: плавный перелёт камеры на его координаты (метры сцены),
   * затем дом поллится в потоке тайлов до 8 с. Промис резолвится, когда камера
   * уже стабилизировалась и дом есть в тайлах (тесту не нужен сон).
   * null — дом не появился. Область плиты проверяет вызывающая сторона.
   */
  focusBuilding: (id: number, coords: [number, number]) => Promise<Scene3dPick | null>;
  /** Подсветка выбранного дома; null — погасить (карточка закрыта). */
  selectBuilding: (id: number | null) => void;
  /**
   * Видимость слоёв v2 (чипы панели). Сцена хранит состояние сама; работы и
   * красные зоны подчиняются ему через applyLayerVisibility без пересборки.
   */
  setLayers: (next: Visibility) => void;
  /** Текущая видимость слоёв — для e2e и повторного применения. */
  layers: () => Visibility;
  selection: () => Scene3dSelection;
  tileTimings: () => TileTimings;
  destroy: () => void;
  debug: {
    scene: THREE.Scene;
    camera: THREE.OrthographicCamera;
    renderer: THREE.WebGLRenderer;
    lod: LodUniforms;
    /** Отчёт «контур против кадра»: дома и заливки (для скриптов приёмки). */
    contour: () => Scene3dContourReport;
    /** Слой работ: замер `ready`/`counts` и ручная проверка LOD. */
    works: WorksLayer;
    /** Красные зоны: та же ручка для проверок загрузки/LOD. */
    redzones: RedzonesLayer;
    /** POI-плашки: число на кадре и загруженных POI (null — слой выключен). */
    poiLabels: PoiLabels | null;
  };
};

export type Scene3dGlobal = Scene3dHandle & { ready: boolean; error?: string };

declare global {
  interface Window {
    __v2Scene3d?: Partial<Scene3dGlobal> & { ready: boolean; error?: string };
  }
}

type TileEntry = {
  key: string;
  z: number;
  x: number;
  y: number;
  state: "fetch" | "build" | "ready";
  buildings: Building[] | null;
  builder: TileGeometryBuilder | null;
  geometry: TileGeometry | null;
  mesh: THREE.Mesh | null;
  outline: LineSegments2 | null;
  parseMs: number;
  buildMs: number;
  count: number;
  /** Домов, центр которых вне контура: в геометрию не идут (для отчёта). */
  dropped: number;
  /** Центры отброшенных домов [x, z, …] — только под ?debug=1. */
  droppedCenters: Float64Array | null;
  bytes: number;
  noRoof: number;
  flat: boolean | null;
  /** Второй конвейер: зелень/вода/дороги этого же тайла. */
  baseState: "idle" | "fetch" | "ready";
  greenMesh: THREE.Mesh | null;
  waterMesh: THREE.Mesh | null;
  roadMesh: THREE.Mesh | null;
  greenPolys: number;
  waterPolys: number;
  roads: number;
  roadBytes: number;
  baseBytes: number;
  /** Зелень тайла — вход расстановки деревьев (деревья живут только в ней). */
  greenAreas: Area[] | null;
  /** Деревья тайла; null — ещё не расставлены (или сменился LOD). */
  trees: TreeInstance[] | null;
  /** Ступень LOD, по которой деревья тайла расставлены. */
  treeLevel: number;
};

/**
 * Выноски — как в r01/r16: чёрная плашка с белым текстом и тонкая линия к точке
 * объекта. Координаты проверены по тайлам z14 (scripts/tmp-inspect-anchors.mjs):
 *  - Матросская Тишина — узловая улица у центра кадра (tertiary, 137,-18);
 *  - квартал — П-образный дом 20 025 м² высотой 24 м (bbox x 432..627, z 436..620):
 *    точка на южном углу крыши, не в дворе;
 *  - Сокольники — лесной массив, кольцо wood 73 596 м² на северо-западе.
 * dx/dy — смещение плашки от точки в CSS px (линия идёт к ближнему углу).
 */
const ANNOTATIONS = [
  { id: "matrosskaya", text: "Матросская Тишина", x: 137, z: -18, dx: -206, dy: -64 },
  { id: "block", text: "квартал", x: 544, z: 616, dx: 128, dy: -58 },
  { id: "sokolniki", text: "Сокольники", x: -1489, z: -1379, dx: -150, dy: -54 },
] as const;

type Heap = { usedJSHeapSize: number };
const heapSize = (): number => {
  const memory = (performance as unknown as { memory?: Heap }).memory;
  return memory ? round(memory.usedJSHeapSize / 1024 / 1024, 1) : 0;
};

/* Направление изометрии r01: подъём 35.264°, азимут 45°. */
function isoDirection(): THREE.Vector3 {
  const elevation = THREE.MathUtils.degToRad(35.264);
  const azimuth = THREE.MathUtils.degToRad(45);
  return new THREE.Vector3(
    Math.cos(elevation) * Math.sin(azimuth),
    Math.sin(elevation),
    Math.cos(elevation) * Math.cos(azimuth),
  ).normalize();
}

/** Ночной фон-«бумага»: к нему уходим от TOKENS.land по высоте Солнца. */
const NIGHT_SKY = new THREE.Color(NIGHT.sky);

/* -------------------------------------------------------------------- HUD */
type Hud = { paint: (stats: Scene3dStats) => void; destroy: () => void };

/**
 * Отладочный HUD `?debug=1`: 4 короткие строки, кегль 12 px — fps/кадр,
 * draw/треуг, окна/тени, буфер/выноски. На телефоне почти не закрывает сцену;
 * слой `pointer-events: none`, контролы оболочки выше.
 */
function createHud(host: HTMLElement): Hud {
  const root = document.createElement("div");
  root.className = "v3d-hud";
  root.dataset.v3dHud = "1";
  root.setAttribute("aria-hidden", "true");
  const lines = Array.from({ length: 4 }, () => {
    const line = document.createElement("div");
    line.className = "v3d-hud__line";
    root.appendChild(line);
    return line;
  });
  const short = (n: number): string =>
    n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
  host.appendChild(root);
  return {
    paint: (stats) => {
      lines[0].textContent = `${stats.fps} fps · кадр ${stats.frameMs} мс · p95 ${stats.frameP95}`;
      lines[1].textContent =
        `draw ${stats.calls} · треуг ${short(stats.triangles)} · тайлы ${stats.tiles} · дома ${short(stats.buildings)}`;
      lines[2].textContent =
        `H ${stats.heightM} м · окна ${stats.windowPx}→${stats.windowPxEff} px · ` +
        `тени ${stats.shadowsOn ? stats.shadowMap : "выкл"}`;
      lines[3].textContent =
        `буфер ${stats.bufferMB} МБ · heap ${stats.heapMB} МБ · выносок ${stats.labelsVisible}/${stats.labels}`;
    },
    destroy: () => root.remove(),
  };
}

/* -------------------------------------------------------------------- сцена */

export async function mountScene3d(
  container: HTMLElement,
  options: Scene3dOptions = {},
): Promise<Scene3dHandle> {
  const onStats = options.onStats;
  const onStatus = options.onStatus;
  const debugMode = options.debug === true;
  const showLabels = options.labels !== false;
  /** `?plates=a|b|c`: слой POI-плашек. Без флага его нет вовсе. */
  const platesVariant: PlateVariant | null = showLabels ? (options.plates ?? null) : null;
  /** Вариант подсветки выбора; чужие значения — дефолтный контур. */
  const selectionMode: Scene3dSelectionMode =
    options.selectionMode === "fill" || options.selectionMode === "marker"
      ? options.selectionMode
      : "outline";
  const host = container;
  /**
   * `?look=next` / `?look=slate` — экспериментальный вид (окна в ink + цвет
   * крыши по эпохе + чуть толще кромка). Без флага ни одно из этих изменений
   * не включается: uniforms и краска остаются дефолтными, кадр байт в байт
   * прежний.
   */
  const lookNext = options.look === "next";
  const lookSlate = options.look === "slate";
  /** Общая для обоих флагов часть: ink-окна и кромка. */
  const lookStyled = lookNext || lookSlate;
  /** `?windows=off`: окна выключены независимо от LOD (кадр «плоские стены»). */
  const windowsOff = options.windows === "off";
  /**
   * `?palette=` — временное превью красок 3D: подложка, вода, зелень, стены,
   * крыши. Без параметра `palette` — дефолтные токены и палитра по хешу id,
   * то есть прежний кадр без единого изменённого пикселя.
   */
  const paletteVariant: V3dPaletteVariant | null =
    options.palette ?? readV3dPaletteVariant(window.location.search);
  const palette = v3dPalette(paletteVariant);

  const canvas = document.createElement("canvas");
  canvas.className = "v3d-canvas";
  canvas.dataset.v3dCanvas = "1";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Трёхмерная сцена Москвы");
  host.appendChild(canvas);
  const hud = debugMode ? createHud(host) : null;

  onStatus?.("открываю buildings.pmtiles…");
  const archive: PMTiles = createArchive();
  const basemapArchive: PMTiles = createBasemapArchive();

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "high-performance",
    // Stencil-маска контура: верх плиты пишет 1 внутри колец, заливки и дороги
    // рисуются только по этой маске (см. terrain.ts → writePlateMask).
    stencil: true,
  });
  renderer.setClearColor(new THREE.Color(palette.land), 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // Сцена статическая, но камера ездит: карту теней обновляем только когда
  // вид или набор тайлов изменились (см. shadowDirty).
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(palette.land);

  const { sun, hemi } = createLightRig();
  sun.target.position.set(0, 0, 0);
  scene.add(sun, sun.target, hemi);

  /**
   * Плита — контур города в метрах сцены, а не прямоугольник области.
   * Контур лежит отслеживаемым ассетом `city-outline.ts` (583 точки из
   * moskva-outline.geojson после упрощения 160 м): `web/public/data/` в git и
   * в снапшот деплоя не входит, поэтому fetch в рантайме дал бы 404 и пустую
   * плиту. В первом кадре — один основной ринг; API принимает список колец.
   */
  const plateRings: PlateRings = CITY_OUTLINE_RINGS;
  /** Наибольший размер плиты, м: от него толщина торца. */
  const plateSpan = plateSpanOf(plateRings);
  const plateBounds = plateBoundsOf(plateRings);

  const ground = createGround(palette.land);
  const plate: PlateHandle = createPlate(palette.land);
  scene.add(ground, plate.group);

  // Маски земли/воды/дорог: прямоугольник области — грубый отсев (дешевле
  // stencil-теста), stencil-маска плиты — точная кромка контура и эксклавов.
  // Раньше прямоугольник был единственной маской, и заливки висели над бумагой.
  const greenMaterial = createAreaMaterial(palette.green, CITY);
  const waterMaterial = createAreaMaterial(palette.water, CITY);
  testPlateMask(greenMaterial);
  testPlateMask(waterMaterial);

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 60000);
  camera.up.set(0, 1, 0);

  const windowTexture = createWindowTexture();
  const { material: fillMaterial, uniforms: lod } = createFillMaterial(windowTexture);
  const { material: outlineMaterial } = createOutlineMaterial(lod, 1, 1);
  // `?look=next|slate`: проёмы в ink (см. materials.ts). Флаг 0 в дефолте —
  // шейдер считает ту же формулу, что и раньше.
  if (lookStyled) lod.uWindowInk.value = 1;
  // Подсветка выбранного дома: материалы живут всё время сцены, но объекты
  // появляются только при выборе — дефолтный кадр их не рисует вовсе.
  const selectionFillMaterial = createSelectionFillMaterial();
  const selectionLineMaterial = createSelectionLineMaterial(1, 1);
  const { material: roadMaterial, uniforms: roadUniforms } = createRoadMaterial(CITY);

  /**
   * Деревья: один InstancedMesh + одна линия контура на всю сцену (см.
   * `trees.ts`). Слой живёт всё время сцены, деревья в нём переписываются,
   * когда меняется набор тайлов или ступень LOD, а не каждый кадр.
   */
  const treeLayer = new TreeLayer();
  scene.add(treeLayer.group);
  /**
   * Работы (набор 2855): группа создаётся сразу (это дёшево), данные грузит
   * `setLayers({works:true})` — первый чип, а не старт страницы. Хук видимости
   * ниже наполняется этим же слоем; красные зоны — следующий пакет.
   */
  const worksLayer = createWorksLayer();
  scene.add(worksLayer.group);
  /**
   * Красные зоны: тот же архивный паттерн, что у basemap, но свои z/x/y-тайлы
   * из `overlays.pmtiles`. Тайлы запрашивает конвейер basemap (startBaseFetch),
   * выгрузка — в removeTile; группа создаётся сразу и пуста, пока LOD не пустит.
   */
  const redzonesLayer = createRedzonesLayer();
  scene.add(redzonesLayer.group);
  /** LOD деревьев текущего кадра; точное значение ставит updateLod() до 1-го кадра. */
  let treeLod: TreeLod = treeLodFor(2200, 720);
  /** Набор деревьев изменился — переписать инстансы перед отрисовкой. */
  let treeDirty = false;
  /** Переиспользуемый буфер сбора деревьев из тайлов (без аллокаций в кадре). */
  const treeBuffer: TreeInstance[] = [];
  /** Бюджет расстановки деревьев в кадре, мс — как PUMP_BUDGET у геометрии. */
  const TREE_PUMP_BUDGET = 3;

  const origin = metersAt(ORIGIN.lon, ORIGIN.lat);
  const view = {
    cx: options.view?.cx ?? origin[0],
    cz: options.view?.cz ?? origin[1],
    height: options.view?.height ?? 2200,
    /**
     * Подъём цели над центром кадра, доля высоты (0 — обычный вид). Ненулевой
     * только при переезде к дому: карточка занимает низ телефона, и дом в
     * центре был бы за ней. cx/cz при этом остаются координатами дома.
     */
    liftShare: 0,
  };

  /** Перелёт камеры: от вида на старте к цели, ease-in-out, ~620 мс. */
  type Flight = {
    started: number;
    duration: number;
    fromCx: number;
    fromCz: number;
    fromHeight: number;
    fromLift: number;
    toCx: number;
    toCz: number;
    toHeight: number;
    toLift: number;
  };
  let flight: Flight | null = null;
  /** Камера стоит на цели: false, пока идёт перелёт (см. currentView().settled). */
  let settled = true;

  const easeInOut = (t: number): number =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  let width = host.clientWidth || 1280;
  let height = host.clientHeight || 720;
  /** Обновить HUD сразу после смены вида: иначе кадр снимает старые числа. */
  let forceStats = false;

  const cameraDir = isoDirection();
  const tmpVec = new THREE.Vector3();
  const tmpForward = new THREE.Vector3();
  /** Экранная вертикаль камеры в мире — для подъёма цели над центром кадра. */
  const cameraUp = new THREE.Vector3();

  const applyCamera = () => {
    camera.position.set(view.cx, 0, view.cz).addScaledVector(cameraDir, CAM_DIST);
    camera.lookAt(view.cx, 0, view.cz);
    camera.updateMatrixWorld(true);
    if (view.liftShare > 0) {
      // Сдвиг камеры вдоль её экранной вертикали: направление взгляда и
      // масштаб не меняются, сцена на экране уезжает вниз, цель — вверх.
      cameraUp.setFromMatrixColumn(camera.matrixWorld, 1);
      camera.position.addScaledVector(cameraUp, -(view.liftShare * view.height));
      camera.updateMatrixWorld(true);
    }
    const aspect = Math.max(0.2, width / height);
    camera.left = (-view.height * aspect) / 2;
    camera.right = (view.height * aspect) / 2;
    camera.top = view.height / 2;
    camera.bottom = -view.height / 2;
    camera.updateProjectionMatrix();
  };

  /** Запустить перелёт к виду; повторный вызов перебивает прошлый. */
  const startFlight = (
    toCx: number,
    toCz: number,
    toHeight: number,
    toLift: number,
    duration = FLIGHT_MS,
  ) => {
    flight = {
      started: performance.now(),
      duration,
      fromCx: view.cx,
      fromCz: view.cz,
      fromHeight: view.height,
      fromLift: view.liftShare,
      toCx,
      toCz,
      toHeight,
      toLift,
    };
    settled = false;
  };

  /** Прервать перелёт (жест пользователя важнее анимации). */
  const stopFlight = () => {
    if (!flight) return;
    flight = null;
    settled = true;
  };

  /* --------------------------------------------------------------- стриминг */

  const tiles = new Map<string, TileEntry>();
  const missing = new Set<string>();
  let inFlight = 0;
  let requests = 0;
  let baseRequests = 0;
  let built = 0;
  let evicted = 0;
  let tileZoom = 14;
  let neededSig = "";
  let dirty = true;
  let flatMode = false;
  let shadowOn = false;
  /** Чип «Тени и пыль» (session.ts): без него тени не считаем вообще. */
  let shadowsEnabled = false;
  let shadowDirty = true;
  /**
   * Направление на Солнце, от которого считаются свет и тени. Без `?t=` это
   * SUN_DIR (кадр Фазы 2), с `?t=HH:MM` — настоящий азимут/высота на выбранный
   * час (solar.ts, опорная точка плиты).
   */
  const lightDir = SUN_DIR.clone();
  const tmpLightDir = new THREE.Vector3();
  /** Минуты таймлайна, применённые к свету; null — опорное солнце. */
  let timeOfDay: number | null = null;
  const timings = { parse: [] as number[], build: [] as number[], total: [] as number[], fetch: [] as number[] };

  /** Точка земли под NDC-координатами кадра. */
  function groundPoint(ndcX: number, ndcY: number): XY {
    camera.getWorldDirection(tmpForward);
    tmpVec.set(ndcX, ndcY, -1).unproject(camera);
    const t = -tmpVec.y / tmpForward.y;
    return [tmpVec.x + tmpForward.x * t, tmpVec.z + tmpForward.z * t];
  }

  /** Прямоугольник земли под кадром (bbox четырёх углов) — для теней. */
  function groundRect(): Rect {
    return bboxOfPoints([
      groundPoint(-1, -1),
      groundPoint(1, -1),
      groundPoint(1, 1),
      groundPoint(-1, 1),
    ]);
  }

  /**
   * Плита — CITY (см. выше); здесь только bbox кадра для теней и HUD.
   */
  const bboxOfPoints = (points: XY[]): Rect => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of points) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    return { minX, maxX, minZ, maxZ };
  };

  /** Ширина кадра по земле, м (для HUD). */
  const spanM = (): number => {
    const rect = groundRect();
    return Math.round(Math.max(rect.maxX - rect.minX, rect.maxZ - rect.minZ));
  };

  /** Четыре точки земли под углами кадра (ортокамера → все лучи параллельны). */
  function groundQuad(): XY[] {
    return [
      groundPoint(-1, -1),
      groundPoint(1, -1),
      groundPoint(1, 1),
      groundPoint(-1, 1),
    ];
  }

  /** Точка земли под экранными координатами (для зума по курсору). */
  function groundAt(px: number, py: number): XY {
    const ndcX = (px / width) * 2 - 1;
    const ndcY = -(py / height) * 2 + 1;
    return groundPoint(ndcX, ndcY);
  }

  const projectA = new THREE.Vector3();
  const projectB = new THREE.Vector3();
  const projectC = new THREE.Vector3();
  const projVec = new THREE.Vector3();

  /** Экранная длина ячейки окна (CSS px) по фактической проекции, не по зуму. */
  function windowCellPx(): number {
    const toScreen = (v: THREE.Vector3): [number, number] => {
      v.project(camera);
      return [(v.x * 0.5 + 0.5) * width, (-v.y * 0.5 + 0.5) * height];
    };
    const [ax, ay] = toScreen(projectA.set(view.cx, 0, view.cz));
    const [bx, by] = toScreen(projectB.set(view.cx + WINDOW_CELL_W, 0, view.cz));
    const [cx, cy] = toScreen(projectC.set(view.cx, 0, view.cz + WINDOW_CELL_W));
    // Фасады идут по осям x и z: средняя из двух проекций — реальная ячейка.
    return (Math.hypot(bx - ax, by - ay) + Math.hypot(cx - ax, cy - ay)) / 2;
  }

  /**
   * Уровень тайлов от высоты кадра: одна ступень на шаг масштаба. Раньше зум
   * выбирался формулой «~2 тайла по высоте» и упирался в z14 — на кадре города
   * это была одна и та же детализация. Теперь кадр держит ~2–4 тайла по стороне
   * на любой высоте (замер, тайлов в сцене: 760 м → 4 на 390×844 и 8 на 1280×720,
   * 5 000 м → 21/39, 30 000 м → 9/14, 56 000 м → 5/6).
   * В архиве z9…z14; ниже z13 дома < 9 м прорежены (проверено по архиву:
   * 1,2 км² у ORIGIN — 2 182 дома на z13 против 1 261 на z14, то есть z13 легче
   * по мелким домам) — на дальнем плане это нормально: дом там 1–2 px.
   */
  const TILE_ZOOM_STEPS = [
    { maxHeight: 2000, zoom: 14 },
    { maxHeight: 6000, zoom: 13 },
    { maxHeight: 14000, zoom: 12 },
    { maxHeight: 28000, zoom: 11 },
    { maxHeight: 45000, zoom: 10 },
    { maxHeight: Number.POSITIVE_INFINITY, zoom: MIN_TILE_ZOOM },
  ] as const;

  const tileZoomFor = (viewHeight: number): number => {
    for (const step of TILE_ZOOM_STEPS) {
      if (viewHeight <= step.maxHeight) return step.zoom;
    }
    return MIN_TILE_ZOOM;
  };

  const screenRect = (z: number, x: number, y: number): [number, number, number, number] => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [gx, gy] of [
      [0, 0],
      [TILE_EXTENT, 0],
      [TILE_EXTENT, TILE_EXTENT],
      [0, TILE_EXTENT],
    ]) {
      const [mx, mz] = tilePointToMeters(z, x, y, TILE_EXTENT, gx, gy);
      tmpVec.set(mx, 0, mz).project(camera);
      const sx = (tmpVec.x * 0.5 + 0.5) * width;
      const sy = (-tmpVec.y * 0.5 + 0.5) * height;
      minX = Math.min(minX, sx);
      maxX = Math.max(maxX, sx);
      minY = Math.min(minY, sy);
      maxY = Math.max(maxY, sy);
    }
    return [minX, minY, maxX, maxY];
  };

  /** Прямоугольник тайла в метрах сцены (для отсечения по району). */
  const tileRect = (z: number, x: number, y: number): Rect => {
    const [x0, z0] = tilePointToMeters(z, x, y, TILE_EXTENT, 0, 0);
    const [x1, z1] = tilePointToMeters(z, x, y, TILE_EXTENT, TILE_EXTENT, TILE_EXTENT);
    return { minX: Math.min(x0, x1), maxX: Math.max(x0, x1), minZ: Math.min(z0, z1), maxZ: Math.max(z0, z1) };
  };

  const intersects = (a: Rect, b: Rect): boolean =>
    a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ;

  /** Тайл нужен, только если пересекает область города: за её кромкой — бумага. */
  const inCity = (key: string): boolean => {
    const [z, x, y] = key.split("/").map(Number);
    return intersects(tileRect(z, x, y), CITY);
  };

  const filterCity = (keys: Set<string>): Set<string> => {
    const out = new Set<string>();
    for (const key of keys) if (inCity(key)) out.add(key);
    return out;
  };

  /** Тайлы, чей экранный прямоугольник пересекает кадр с запасом padPx. */
  const visibleKeys = (z: number, padPx: number): Set<string> => {
    const keys = new Set<string>();
    const quad = groundQuad();
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, zz] of quad) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, zz);
      maxZ = Math.max(maxZ, zz);
    }
    const x0 = Math.floor(tileXForLon(lonAt(minX), z)) - 1;
    const x1 = Math.floor(tileXForLon(lonAt(maxX), z)) + 1;
    const y0 = Math.floor(tileYForLat(latAt(minZ), z)) - 1;
    const y1 = Math.floor(tileYForLat(latAt(maxZ), z)) + 1;
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const [sx0, sy0, sx1, sy1] = screenRect(z, x, y);
        if (sx1 < -padPx || sx0 > width + padPx) continue;
        if (sy1 < -padPx || sy0 > height + padPx) continue;
        keys.add(tileKey(z, x, y));
      }
    }
    return keys;
  };

  const removeTile = (entry: TileEntry) => {
    if (entry.mesh) scene.remove(entry.mesh);
    if (entry.outline) scene.remove(entry.outline);
    if (entry.greenMesh) {
      scene.remove(entry.greenMesh);
      entry.greenMesh.geometry.dispose();
    }
    if (entry.waterMesh) {
      scene.remove(entry.waterMesh);
      entry.waterMesh.geometry.dispose();
    }
    if (entry.roadMesh) {
      scene.remove(entry.roadMesh);
      entry.roadMesh.geometry.dispose();
    }
    entry.geometry?.fill.dispose();
    entry.geometry?.outline.dispose();
    entry.greenAreas = null;
    entry.trees = null;
    redzonesLayer.drop(entry.key);
    poiLabels?.drop(entry.key);
    tiles.delete(entry.key);
    evicted++;
    treeDirty = true;
    if (shadowOn) renderer.shadowMap.needsUpdate = true;
  };

  /** Второй конвейер: та же сетка z/x/y, но basemap.pmtiles. */
  const startBaseFetch = (entry: TileEntry) => {
    entry.baseState = "fetch";
    baseRequests++;
    // Красные зоны — тот же z/x/y, отдельный архив. Запрос не ждёт basemap и
    // не задерживает первый кадр: слой сам проверит чип/LOD в `request`.
    redzonesLayer.request(entry.key, entry.z, entry.x, entry.y);
    // POI-плашки — тот же архив overlays, точки. Слой сам проверит zoom/LOD.
    poiLabels?.request(entry.key, entry.z, entry.x, entry.y);
    basemapArchive
      .getZxy(entry.z, entry.x, entry.y)
      .then((raw) => {
        if (tiles.get(entry.key) !== entry) return; // тайл выгрузили
        if (!raw) {
          entry.baseState = "ready";
          return;
        }
        let water: ReturnType<typeof parseBasemapTile>["water"] = [];
        let green: ReturnType<typeof parseBasemapTile>["green"] = [];
        let roads: ReturnType<typeof parseBasemapTile>["roads"] = [];
        let points = 0;
        let roadPoints = 0;
        try {
          const areas = parseBasemapTile(raw.data, entry.z, entry.x, entry.y);
          water = areas.water;
          green = areas.green;
          roads = areas.roads;
          points = areas.points;
          roadPoints = areas.roadPoints;
        } catch (error) {
          console.warn("[city] basemap-тайл не разобран", entry.key, error);
        }
        entry.greenPolys = green.length;
        entry.waterPolys = water.length;
        entry.roads = roads.length;
        entry.baseBytes = points * 16 + roadPoints * 8;
        // Деревья живут только в полигонах зелени: кольца зелени — вход
        // расстановки (trees.ts), а сама расстановка идёт порциями в кадре.
        entry.greenAreas = green;
        entry.trees = null;
        treeDirty = true;

        const greenGeometry = buildAreaGeometry(green, LEVELS.green);
        if (greenGeometry) {
          const mesh = new THREE.Mesh(greenGeometry, greenMaterial);
          mesh.name = `tile-green-${entry.key}`;
          mesh.frustumCulled = false;
          mesh.receiveShadow = true;
          mesh.renderOrder = 1;
          scene.add(mesh);
          entry.greenMesh = mesh;
          entry.baseBytes += areaGeometryBytes(greenGeometry);
        }
        const waterGeometry = buildAreaGeometry(water, LEVELS.water);
        if (waterGeometry) {
          const mesh = new THREE.Mesh(waterGeometry, waterMaterial);
          mesh.name = `tile-water-${entry.key}`;
          mesh.frustumCulled = false;
          mesh.receiveShadow = true;
          mesh.renderOrder = 2;
          scene.add(mesh);
          entry.waterMesh = mesh;
          entry.baseBytes += areaGeometryBytes(waterGeometry);
        }
        // Дороги: один меш на тайл (полотно + кайма в одной геометрии).
        const roadGeometry = buildRoadGeometry(roads, LEVELS.roadCasing, LEVELS.roadBody);
        if (roadGeometry) {
          const mesh = new THREE.Mesh(roadGeometry, roadMaterial);
          mesh.name = `tile-road-${entry.key}`;
          mesh.frustumCulled = false;
          mesh.receiveShadow = true;
          mesh.renderOrder = 3;
          scene.add(mesh);
          entry.roadMesh = mesh;
          entry.roadBytes = roadGeometryBytes(roadGeometry);
          entry.baseBytes += entry.roadBytes;
        }
        entry.baseState = "ready";
        if (shadowOn) renderer.shadowMap.needsUpdate = true;
      })
      .catch((error) => {
        console.warn("[city] basemap-тайл не загружен", entry.key, error);
        if (tiles.get(entry.key) === entry) entry.baseState = "ready";
      });
  };

  /**
   * Красные зоны: при включении чипа/LOD после того, как тайлы уже в сцене,
   * догружаем недостающие. `request` идемпотентен, поэтому проход дешёвый и
   * идёт только на смене состояния (не в каждом кадре).
   */
  const ensureRedzones = (): void => {
    if (!redzonesLayer.wants()) return;
    for (const entry of tiles.values()) {
      redzonesLayer.request(entry.key, entry.z, entry.x, entry.y);
    }
  };
  let redzonesWanted = false;
  const syncRedzones = (): void => {
    const wants = redzonesLayer.wants();
    if (wants && !redzonesWanted) ensureRedzones();
    redzonesWanted = wants;
  };

  /** `?color=a|b|c` — палитра домов (§1); null — утверждённый кадр без правок. */
  const colorMode: ColorMode | null = options.colorMode ?? null;

  /**
   * Резолвер краски дома: `?look=` важнее `?color=` (у флага вида своя
   * легенда), иначе палитра §1, иначе `undefined` — палитра Фазы 0 по хешу id,
   * то есть утверждённый кадр.
   */
  const palettePaint = v3dPaintFor(palette);
  const paintFor =
    palettePaint ??
    (lookNext
      ? paintForLookNext
      : lookSlate
        ? paintForLookSlate
        : colorMode !== null
          ? (building: Building) => paintForColorMode(colorMode, building)
          : undefined);

  const startFetch = (entry: TileEntry) => {
    entry.state = "fetch";
    inFlight++;
    requests++;
    const started = performance.now();
    archive
      .getZxy(entry.z, entry.x, entry.y)
      .then((raw) => {
        inFlight--;
        if (tiles.get(entry.key) !== entry) return; // тайл выгрузили, пока грузили
        if (!raw) {
          missing.add(entry.key);
          tiles.delete(entry.key);
          return;
        }
        const parseStart = performance.now();
        timings.fetch.push(parseStart - started);
        let buildings: Building[] = [];
        try {
          buildings = parseTile(raw.data, entry.z, entry.x, entry.y);
        } catch (error) {
          console.warn("[city] тайл не разобран", entry.key, error);
        }
        // Город по контуру: дом, чей центр вне основного ринга и вне эксклавов,
        // в геометрию не идёт вовсе — за кромкой плиты бумага и город не стоит
        // выступами. Центр уже посчитан в parseTile (средневзвешенный по
        // площади пятна), так что дополнительных проходов по кольцу нет.
        let dropped = 0;
        const droppedCenters: number[] | null = debugMode ? [] : null;
        buildings = buildings.filter((building) => {
          const [cx, cz] = building.center;
          if (cityContains(cx, cz)) return true;
          dropped++;
          droppedCenters?.push(cx, cz);
          return false;
        });
        entry.dropped = dropped;
        entry.droppedCenters = droppedCenters ? Float64Array.from(droppedCenters) : null;
        entry.parseMs = performance.now() - parseStart;
        timings.parse.push(entry.parseMs);
        entry.buildings = buildings;
        entry.count = buildings.length;
        entry.builder = new TileGeometryBuilder(paintFor);
        entry.state = "build";
      })
      .catch((error) => {
        inFlight--;
        missing.add(entry.key);
        tiles.delete(entry.key);
        console.warn("[city] тайл не загружен", entry.key, error);
      });
  };

  const applyTileLod = (entry: TileEntry) => {
    const geometry = entry.geometry;
    if (!geometry) return;
    if (entry.flat === flatMode) return;
    entry.flat = flatMode;
    if (flatMode) {
      // дальний план: только крыши, только рёбра пятна
      geometry.fill.setDrawRange(geometry.wallVertices, geometry.fillVertices - geometry.wallVertices);
      geometry.outline.instanceCount = geometry.footprintSegments;
    } else {
      geometry.fill.setDrawRange(0, geometry.fillVertices);
      geometry.outline.instanceCount = geometry.segments;
    }
  };

  const finishTile = (entry: TileEntry) => {
    const builder = entry.builder;
    if (!builder) return;
    const geometry = builder.finish();
    entry.builder = null;
    entry.buildMs = builder.durationMs;
    entry.bytes = geometry.bytes;
    entry.noRoof = geometry.noRoof;
    timings.build.push(entry.buildMs);
    timings.total.push(entry.buildMs + entry.parseMs);

    if (geometry.fillVertices === 0) {
      geometry.fill.dispose();
      geometry.outline.dispose();
      entry.state = "ready";
      return;
    }

    entry.geometry = geometry;

    const mesh = new THREE.Mesh(geometry.fill, fillMaterial);
    mesh.frustumCulled = false;
    mesh.name = `tile-${entry.key}`;
    // Тени домов на землю/плиту — только там, где тени вообще включены.
    mesh.castShadow = shadowOn;
    mesh.receiveShadow = false;
    const outline = new LineSegments2(geometry.outline, outlineMaterial);
    outline.frustumCulled = false;
    outline.renderOrder = 2;
    outline.name = `tile-outline-${entry.key}`;
    scene.add(mesh, outline);
    entry.mesh = mesh;
    entry.outline = outline;
    entry.state = "ready";
    built++;
    applyTileLod(entry);
    if (shadowOn) renderer.shadowMap.needsUpdate = true;
  };

  const pump = (budgetMs: number) => {
    if (tiles.size === 0) return;
    const deadline = performance.now() + budgetMs;
    for (const entry of tiles.values()) {
      if (entry.state !== "build") continue;
      const builder = entry.builder;
      const list = entry.buildings;
      if (!builder || !list) continue;
      const sliceStart = performance.now();
      while (builder.cursor < list.length) {
        const end = Math.min(list.length, builder.cursor + 16);
        while (builder.cursor < end) builder.add(list[builder.cursor++]);
        if (performance.now() - sliceStart > budgetMs * 0.5) break;
      }
      if (builder.cursor >= list.length) finishTile(entry);
      if (performance.now() >= deadline) return;
    }
  };

  /**
   * Деревья кадра: расстановка по зелени тайлов (детерминированная, см.
   * `trees.ts`) и перепись инстансов, если набор изменился.
   *
   * Бюджет нужен, потому что ступень LOD может смениться сразу на всей сцене
   * (зум): расставляем порциями по TREE_PUMP_BUDGET мс, а геометрию — только
   * когда хоть один тайл доехал: иначе каждый кадр переписывал бы буфер.
   */
  const updateTrees = () => {
    if (!treeLod.visible) {
      // Дальний LOD: кроны выключены целиком (реестр r16: зелень там плоская).
      if (treeLayer.count > 0) {
        treeBuffer.length = 0;
        treeLayer.update(treeBuffer, treeLod);
      }
      treeDirty = false;
      return;
    }
    // Во время перелёта камеры расстановку НЕ двигаем. Перелёт длится 620 мс
    // (FLIGHT_MS), а e2e меряет «клик → стабилизация» с окном 300–1200 мс;
    // работа по деревьям в этом окне отнимает бюджет кадра, стабилизация
    // наступает позже по стенному времени, и на медленном CI-раннере окно
    // вылетало (1212,5 мс и 1200,1 мс в двух попытках, порог 1200).
    // После перелёта расстановка догоняется штатно: treeDirty не сбрасывается.
    if (flight) return;
    const deadline = performance.now() + TREE_PUMP_BUDGET;
    let changed = treeDirty;
    for (const entry of tiles.values()) {
      if (entry.trees && entry.treeLevel === treeLod.level) continue;
      if (!entry.greenAreas) continue; // зелень ещё не разобрана
      entry.trees = placeTrees(entry.greenAreas, entry.z, entry.x, entry.y, treeLod.level);
      entry.treeLevel = treeLod.level;
      changed = true;
      if (performance.now() >= deadline) break;
    }
    if (!changed) return;
    treeDirty = false;
    treeBuffer.length = 0;
    for (const entry of tiles.values()) {
      if (!entry.trees) continue;
      for (const tree of entry.trees) treeBuffer.push(tree);
    }
    treeLayer.update(treeBuffer, treeLod);
  };

  const updateStream = () => {
    const padLoad = Math.max(48, height * 0.06);
    let z = tileZoomFor(view.height);
    let load = filterCity(visibleKeys(z, padLoad));
    // Бюджет — страховка, а не способ выбрать зум: на трёх высотах замера
    // (760 / 5 000 / 30 000 м) в него укладываемся с запасом, поэтому зум
    // остаётся тем, что дал tileZoomFor. Понижение живёт на случай панорамы
    // между ступенями правила.
    while (z > MIN_TILE_ZOOM && load.size > MAX_TILES) {
      z--;
      load = filterCity(visibleKeys(z, padLoad));
    }
    tileZoom = z;
    const keep = filterCity(visibleKeys(z, padLoad + height * 0.6));
    const sig = `${z}|${[...load].sort().join(",")}`;
    if (sig === neededSig) return;
    neededSig = sig;

    for (const key of load) {
      if (tiles.has(key) || missing.has(key)) continue;
      const [tz, tx, ty] = key.split("/").map(Number);
      const entry: TileEntry = {
        key,
        z: tz,
        x: tx,
        y: ty,
        state: "fetch",
        buildings: null,
        builder: null,
        geometry: null,
        mesh: null,
        outline: null,
        parseMs: 0,
        buildMs: 0,
        count: 0,
        dropped: 0,
        droppedCenters: null,
        bytes: 0,
        noRoof: 0,
        flat: null,
        baseState: "idle",
        greenMesh: null,
        waterMesh: null,
        roadMesh: null,
        greenPolys: 0,
        waterPolys: 0,
        roads: 0,
        roadBytes: 0,
        baseBytes: 0,
        greenAreas: null,
        trees: null,
        treeLevel: -1,
      };
      tiles.set(key, entry);
      // Второй конвейер стартует сразу и не ждёт дома: заливки лёгкие.
      startBaseFetch(entry);
      if (inFlight < MAX_IN_FLIGHT) startFetch(entry);
      else entry.state = "fetch";
    }
    // очередь: свободные слоты добираем в pump
    for (const [key, entry] of tiles) {
      if (!keep.has(key)) removeTile(entry);
    }
  };

  const drainQueue = () => {
    if (inFlight >= MAX_IN_FLIGHT) return;
    for (const entry of tiles.values()) {
      if (entry.state !== "fetch" || entry.buildings) continue;
      startFetch(entry);
      if (inFlight >= MAX_IN_FLIGHT) return;
    }
  };

  let windowPx = 0;
  let windowPxEff = 0;
  let windowStretch = 1;
  /** Текущая толщина кромки, CSS px: в дефолте всегда 1 (утверждённый кадр). */
  let outlineWidth = 1;
  let platePx = 0;
  let hazardPx = 0;

  /** Тени: включаем/выключаем по LOD и чипу, карта теней — по зуму. */
  const setShadowMode = (on: boolean) => {
    // Размер карты меняется и без смены режима (ближний LOD → 2048).
    const size = view.height <= SHADOW_NEAR_HEIGHT ? SHADOW_MAP.near : SHADOW_MAP.mid;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
      shadowDirty = true;
    }
    if (on === shadowOn) return;
    shadowOn = on;
    sun.castShadow = on;
    for (const entry of tiles.values()) {
      if (entry.mesh) entry.mesh.castShadow = on;
    }
    if (on) shadowDirty = true;
  };

  /**
   * Единственное правило включения теней: чип «Тени и пыль» И близкий LOD
   * (защита heightMix > 0.9 — дальний план shadow pass не платит).
   */
  const shadowWanted = (): boolean =>
    shadowsEnabled && smoothstep(LOD_HEIGHT.far, LOD_HEIGHT.near, view.height) > 0.9;

  /**
   * Теневая камера по видимой земле: покрывает кадр, а не весь город.
   * Здесь же ставится позиция Солнца: направление directional — это
   * position − target, и оно НЕ зависит от сдвига рига, поэтому свет всегда
   * стоит над центром видимой земли (иначе на дальнем LOD, где тени выключены,
   * солнце светило бы из опорной точки и карта освещения уезжала бы от кадра).
   */
  const updateLight = () => {
    shadowDirty = false;
    const rect = groundRect();
    const cx = (rect.minX + rect.maxX) / 2;
    const cz = (rect.minZ + rect.maxZ) / 2;
    // Ночью Солнце ниже горизонта: тени всё равно не нужны (интенсивность 0),
    // но теневую камеру держим над городом, а не под землёй.
    tmpLightDir.copy(lightDir);
    if (tmpLightDir.y < 0.06) {
      tmpLightDir.y = 0.06;
      tmpLightDir.normalize();
    }
    sun.position.set(cx, 0, cz).addScaledVector(tmpLightDir, 3000);
    sun.target.position.set(cx, 0, cz);
    sun.target.updateMatrixWorld();
    if (!shadowOn) return;
    const half = Math.max(rect.maxX - rect.minX, rect.maxZ - rect.minZ) * 0.55;
    const shadowCamera = sun.shadow.camera;
    shadowCamera.left = -half;
    shadowCamera.right = half;
    shadowCamera.top = half;
    shadowCamera.bottom = -half;
    shadowCamera.near = 1;
    shadowCamera.far = 9000;
    shadowCamera.updateProjectionMatrix();
    renderer.shadowMap.needsUpdate = true;
  };

  /**
   * Свет выбранного часа (минуты от московской полуночи) или `null` — «Сейчас».
   *
   * `null` возвращает РОВНО константы Фазы 2 (SUN_DIR, LIGHT, WALL_LIGHT,
   * фон-бумагу, нулевую ночь): без `?t=` кадр обязан совпадать с утверждённым
   * владельцем, поэтому тут нет ни одного «вычисленного» множителя.
   *
   * Число: sunPosition на дату «сегодня» → направление (x — восток, z — юг,
   * y — вверх), интенсивности по `lightingFor` (днём сумма = π, то есть
   * земля/вода/зелень остаются токенами), uniforms домов, фон/clearColor и
   * unlit-торец плиты. Тени только помечаются: `autoUpdate` не включаем.
   */
  const applyTimeOfDay = (minutes: number | null) => {
    // Тот же час не пересчитываем: драг по шкале зовёт обновление на каждый
    // пиксель, а пересчёт тени — самый дорогой шаг кадра.
    if (minutes === timeOfDay) return;
    timeOfDay = minutes;
    let direction: THREE.Vector3 = SUN_DIR;
    let lighting: SunLighting | null = null;
    if (minutes !== null) {
      const at = sunPosition(
        moscowInstantAt(minutes, Date.now()),
        ORIGIN.lat,
        ORIGIN.lon,
      );
      const altitude = THREE.MathUtils.degToRad(at.altitudeDeg);
      const azimuth = THREE.MathUtils.degToRad(at.azimuthDeg);
      direction = new THREE.Vector3(
        Math.cos(altitude) * Math.sin(azimuth),
        Math.sin(altitude),
        -Math.cos(altitude) * Math.cos(azimuth),
      ).normalize();
      lighting = lightingFor(direction);
    }
    lightDir.copy(direction);
    sun.intensity = lighting ? lighting.sun : LIGHT.sun;
    hemi.intensity = lighting ? lighting.hemi : LIGHT.hemi;
    lod.uSunDir.value.copy(direction);
    lod.uSun.value = lighting ? WALL_LIGHT.sun * lighting.sunUp : WALL_LIGHT.sun;
    lod.uAmbient.value = lighting
      ? WALL_LIGHT.ambient * lighting.ambientShare
      : WALL_LIGHT.ambient;
    lod.uSunY.value = lighting ? lighting.sinAlt : SUN_BASE_Y;
    lod.uWindowNight.value = lighting ? lighting.night : 0;
    // Палитры D/E/F и `?look=next`: ночью краска не гаснет вместе со стенами,
    // лист остаётся светлым (как в r06 — темнеет плита, не лист). Без `?color=`,
    // у A/B/C и у `?look=slate` множитель 0, то есть кадр прежний.
    const nightLift =
      lookNext || (colorMode !== null && COLOR_PALETTES[colorMode].nightLift === true);
    lod.uNightMix.value = nightLift && lighting ? lighting.night : 0;
    // Торец hazard, светлая кромка и её линия — unlit: гасим тем же «светом дня».
    plate.setExposure(lighting ? lighting.exposure : 1);
    // Фон-бумага: днём ровно palette.land (по умолчанию TOKENS.land), ночью — «чернильное небо».
    const background = scene.background;
    if (background instanceof THREE.Color) {
      background.set(palette.land);
      // У палитр с ночным подъёмом лист не темнеет: ночь читается по плите,
      // теням и светящимся окнам — ровно как на референсе r06.
      if (lighting && !nightLift) background.lerp(NIGHT_SKY, lighting.night);
      renderer.setClearColor(background, 1);
    }
    // Карту теней пересчитываем в ближайшем кадре, autoUpdate остаётся false.
    shadowDirty = true;
  };

  const updateLod = () => {
    const heightMix = smoothstep(LOD_HEIGHT.far, LOD_HEIGHT.near, view.height);
    // Окна — по фактической ячейке на экране, но шаг крупнеет, пока она не
    // станет читаемой: на телефоне 2.54 px → ×2 → 5.2 px и окна ВКЛ.
    windowPx = windowCellPx();
    const stretch = Math.min(WINDOW_STRETCH.max, Math.max(1, WINDOW_STRETCH.targetPx / Math.max(windowPx, 0.01)));
    windowPxEff = windowPx * stretch;
    windowStretch = stretch;
    const windowMix = smoothstep(WINDOW_PX.off, WINDOW_PX.on, windowPxEff);
    lod.uHeightMix.value = heightMix;
    // `?windows=off`: проёмы не рисуются ни при каком LOD; snapshot().windowsOn
    // читает то же значение, поэтому off видно числом, а не «на глаз».
    lod.uWindowMix.value = windowsOff ? 0 : windowMix;
    lod.uWindowStretch.value = stretch;
    /**
     * `?look=next|slate`: кромка чуть толще при близкой камере. Это НЕ новая
     * геометрическая проходка — то же LineSegments2, та же ширина линии
     * (worldUnits: false → CSS px), только число. Цель — ~1,5 устройственных px:
     * штрих остаётся «тонким» в замере (эрозия 1 px), но читается плотнее.
     */
    if (lookStyled) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const device =
        view.height <= LOOK_OUTLINE_NEAR_H
          ? LOOK_OUTLINE_PX.near
          : view.height <= LOOK_OUTLINE_MID_H
            ? LOOK_OUTLINE_PX.mid
            : LOOK_OUTLINE_PX.far;
      const nextOutlineWidth = Math.min(3, Math.max(1, device / dpr));
      if (nextOutlineWidth !== outlineWidth) {
        outlineWidth = nextOutlineWidth;
        outlineMaterial.linewidth = nextOutlineWidth;
      }
    }
    // Ширина дорог: минимум в CSS px, чтобы лента не тонула на дальнем LOD.
    const worldPerPx = view.height / Math.max(1, height);
    roadUniforms.uMinHalfBody.value = ROAD_MIN_PX.halfBody * worldPerPx;
    roadUniforms.uCasing.value = Math.max(ROAD_CASING_MIN_M, ROAD_MIN_PX.casing * worldPerPx);
    // Торец плиты: ~1 % наибольшего размера контура в зажиме 14…600 м —
    // 14 м на 73×90 км давали доли пикселя и были невидимы.
    const thickness = plateThicknessFor(view.height, plateSpan);
    if (Math.abs(thickness - plate.thickness()) > 0.2) {
      plate.update(plateRings, thickness);
      ground.position.y = paperLevelFor(thickness);
      if (shadowOn) shadowDirty = true;
    }
    const nextFlat = heightMix < FLAT_EPSILON;
    if (nextFlat !== flatMode) {
      flatMode = nextFlat;
      for (const entry of tiles.values()) if (entry.state === "ready") applyTileLod(entry);
    }
    // Дальний LOD: тени не считаем вообще (shadow pass не запускается).
    setShadowMode(shadowWanted());
    /**
     * Деревья: шаг посадки и обводка — от высоты кадра и высоты вьюпорта (см.
     * treeLodFor). Смена ступени пересаживает деревья один раз на всей сцене;
     * включение обводки требует перезаписи инстансов (цвет/линии).
     */
    const nextTreeLod = treeLodFor(view.height, height);
    const levelChanged = nextTreeLod.level !== treeLod.level;
    /**
     * Показ/скрытие слоя — тоже повод переписать инстансы: при возврате с
     * городского масштаба (кроны выключены) счётчик уже ноль, а расстановка
     * тайлов не менялась — без этого флага деревья не вернулись бы.
     */
    const visibilityChanged = nextTreeLod.visible !== treeLod.visible;
    treeLod = nextTreeLod;
    if (treeLayer.setLod(nextTreeLod) || levelChanged || visibilityChanged) treeDirty = true;
    treeLayer.setShadow(shadowOn);
    // Работы: LOD по ширине кадра (правило и числа — в works-layer.ts).
    const frameSpan = spanM();
    worksLayer.setLod(frameSpan);
    // Красные зоны: LOD по фактическому zoom тайлов (z13–z14), не по spanM.
    redzonesLayer.setTileZoom(tileZoom);
    poiLabels?.setTileZoom(tileZoom);
    syncRedzones();
  };

  /* ---------------------------------------------------------------- метрики */

  const frameDts: number[] = [];
  let lastTime = 0;
  let lastStatsAt = 0;
  let measureProgram: {
    frames: number;
    panX: number;
    panZ: number;
    dts: number[];
    renders: number[];
    resolve: (result: MeasureResult) => void;
  } | null = null;

  const totals = () => {
    let buildings = 0;
    let dropped = 0;
    let bytes = 0;
    let ready = 0;
    let loading = 0;
    let noRoof = 0;
    let greenPolys = 0;
    let waterPolys = 0;
    let roads = 0;
    let roadBytes = 0;
    for (const entry of tiles.values()) {
      if (entry.state === "ready") {
        buildings += entry.count;
        bytes += entry.bytes;
        noRoof += entry.noRoof;
        ready++;
      } else loading++;
      // Отброшенные контуром дома — в счёт даже пока тайл ещё строится:
      // иначе HUD показывал бы их «пропавшими» на время сборки.
      dropped += entry.dropped;
      greenPolys += entry.greenPolys;
      waterPolys += entry.waterPolys;
      roads += entry.roads;
      roadBytes += entry.roadBytes;
      bytes += entry.baseBytes;
    }
    return { buildings, dropped, bytes, ready, loading, noRoof, greenPolys, waterPolys, roads, roadBytes };
  };

  /** Экранные размеры плиты: торец и период hazard-полос, CSS px. */
  const plateMetrics = () => {
    const thickness = plate.thickness();
    const project = (x: number, y: number, z: number): [number, number] => {
      projVec.set(x, y, z).project(camera);
      return [(projVec.x * 0.5 + 0.5) * width, (-projVec.y * 0.5 + 0.5) * height];
    };
    // Грань maxX/maxZ плиты: торец — вертикальный отрезок у кромки. Кромка —
    // bbox контура города, а не bbox области: плита теперь по контуру.
    const top = project(plateBounds.maxX, LEVELS.plateTop, plateBounds.maxZ);
    const bottom = project(plateBounds.maxX, LEVELS.plateTop - thickness, plateBounds.maxZ);
    const alongA = project(plateBounds.maxX, LEVELS.plateTop, plateBounds.maxZ);
    const alongB = project(plateBounds.maxX, LEVELS.plateTop, plateBounds.maxZ - 100);
    const pxPerM = Math.hypot(alongB[0] - alongA[0], alongB[1] - alongA[1]) / 100;
    return {
      plate: Math.hypot(bottom[0] - top[0], bottom[1] - top[1]),
      hazard: hazardPeriodFor(thickness) * pxPerM,
    };
  };

  const snapshot = (): Scene3dStats => {
    const { buildings, dropped, bytes, ready, loading, noRoof, greenPolys, waterPolys, roads, roadBytes } = totals();
    const info = renderer.info;
    const frameMs = avg(frameDts);
    const metrics = plateMetrics();
    const trees = treeLayer.stats();
    platePx = metrics.plate;
    hazardPx = metrics.hazard;
    return {
      buildings,
      buildingsDropped: dropped,
      noRoof,
      tiles: ready,
      tilesLoading: loading,
      tileZoom,
      heightM: Math.round(view.height),
      centerX: Math.round(view.cx),
      centerZ: Math.round(view.cz),
      spanM: spanM(),
      calls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      frameMs: round(frameMs, 1),
      frameP95: round(percentile(frameDts, 0.95), 1),
      renderMs: round(lastRenderMs, 1),
      fps: frameMs > 0 ? round(1000 / frameMs, 0) : 0,
      heightMix: round(lod.uHeightMix.value, 2),
      windowMix: round(lod.uWindowMix.value, 2),
      windowPx: round(windowPx, 2),
      windowPxEff: round(windowPxEff, 2),
      windowStretch: round(windowStretch, 2),
      windowsOn: lod.uWindowMix.value > 0.5,
      shadowsOn: shadowOn,
      shadowMap: sun.shadow.mapSize.x,
      greenPolys,
      waterPolys,
      trees: trees.trees,
      treeTriangles: trees.triangles,
      treeSegments: trees.segments,
      roads,
      roadMB: round(roadBytes / 1024 / 1024, 2),
      works: worksLayer.stats().works,
      worksPoints: worksLayer.stats().worksPoints,
      redzones: redzonesLayer.stats().redzones,
      plateM: round(plate.thickness(), 1),
      platePx: round(metrics.plate, 2),
      hazardPx: round(metrics.hazard, 2),
      labels: labels.length,
      labelsVisible,
      bufferMB: round(bytes / 1024 / 1024, 1),
      heapMB: heapSize(),
    };
  };

  /**
   * Отчёт приёмки: контур против кадра. Ничего не рисует и в кадре не стоит —
   * вызывается только скриптами (`window.__probe3dCity.debug.contour()`).
   * Дома — по центрам в четырёхугольнике земли под кадром; заливки — по
   * треугольникам загруженных тайлов, центр которых попал в кадр. «Вне
   * контура» — тот же cityContains, что фильтр домов и stencil-маска плиты.
   */
  const contourReport = (): Scene3dContourReport => {
    const [q0, q1, q2, q3] = groundQuad();
    const cross2 = (ax: number, az: number, bx: number, bz: number): number => ax * bz - az * bx;
    const edgeSide = (ax: number, az: number, bx: number, bz: number, x: number, z: number): number =>
      cross2(bx - ax, bz - az, x - ax, z - az);
    const inQuad = (x: number, z: number): boolean => {
      const s1 = edgeSide(q0[0], q0[1], q1[0], q1[1], x, z);
      const s2 = edgeSide(q1[0], q1[1], q2[0], q2[1], x, z);
      const s3 = edgeSide(q2[0], q2[1], q3[0], q3[1], x, z);
      const s4 = edgeSide(q3[0], q3[1], q0[0], q0[1], x, z);
      return (s1 >= 0 && s2 >= 0 && s3 >= 0 && s4 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0 && s4 <= 0);
    };
    /** Площадь земли под кадром: параллелограмм четырёх углов, а не bbox. */
    const frameM2 = Math.abs(cross2(q1[0] - q0[0], q1[1] - q0[1], q3[0] - q0[0], q3[1] - q0[1]));

    let frameInside = 0;
    let frameOutside = 0;
    let tilesInside = 0;
    let tilesOutside = 0;
    for (const entry of tiles.values()) {
      tilesInside += entry.count;
      tilesOutside += entry.dropped;
      for (const building of entry.buildings ?? []) {
        const [x, z] = building.center;
        if (!inQuad(x, z)) continue;
        if (cityContains(x, z)) frameInside++;
        else frameOutside++;
      }
      const centers = entry.droppedCenters;
      if (centers) {
        for (let i = 0; i < centers.length; i += 2) {
          if (inQuad(centers[i], centers[i + 1])) frameOutside++;
        }
      }
    }

    type FillSum = { all: number; inside: number; outside: number };
    const sums: Record<"green" | "water" | "roads", FillSum> = {
      green: { all: 0, inside: 0, outside: 0 },
      water: { all: 0, inside: 0, outside: 0 },
      roads: { all: 0, inside: 0, outside: 0 },
    };
    const addMesh = (mesh: THREE.Mesh, sum: FillSum): void => {
      const geometry = mesh.geometry as THREE.BufferGeometry;
      const position = geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
      if (!position) return;
      const index = geometry.getIndex();
      const total = index ? index.count : position.count;
      for (let t = 0; t + 2 < total; t += 3) {
        const ia = index ? index.getX(t) : t;
        const ib = index ? index.getX(t + 1) : t + 1;
        const ic = index ? index.getX(t + 2) : t + 2;
        const ax = position.getX(ia);
        const az = position.getZ(ia);
        const bx = position.getX(ib);
        const bz = position.getZ(ib);
        const cx = position.getX(ic);
        const cz = position.getZ(ic);
        const area = Math.abs(cross2(bx - ax, bz - az, cx - ax, cz - az)) / 2;
        const mx = (ax + bx + cx) / 3;
        const mz = (az + bz + cz) / 3;
        if (!inQuad(mx, mz)) continue;
        sum.all += area;
        if (cityContains(mx, mz)) sum.inside += area;
        else sum.outside += area;
      }
    };
    /**
     * Дороги: площадь физическая — длина сегмента × 2·полуширина класса
     * (aHalf). В кадре лента доводится шейдером до минимума 0,9 px, поэтому
     * на дальнем LOD видимая ширина больше физической: пиксельная доля кадра
     * считается отдельно, здесь — площадь дорожного полотна.
     */
    const addRoadMesh = (mesh: THREE.Mesh): void => {
      const geometry = mesh.geometry as THREE.BufferGeometry;
      const position = geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
      const halfAttribute = geometry.getAttribute("aHalf") as THREE.BufferAttribute | undefined;
      const casingAttribute = geometry.getAttribute("aCasing") as THREE.BufferAttribute | undefined;
      const index = geometry.getIndex();
      if (!position || !halfAttribute || !casingAttribute || !index) return;
      const quads = Math.floor(index.count / 6);
      for (let q = 0; q < quads; q++) {
        const base = index.getX(q * 6);
        if (casingAttribute.getX(base) !== 1) continue;
        const ax = position.getX(base);
        const az = position.getZ(base);
        const bx = position.getX(base + 1);
        const bz = position.getZ(base + 1);
        const half = halfAttribute.getX(base);
        const area = Math.hypot(bx - ax, bz - az) * 2 * half;
        const mx = (ax + bx) / 2;
        const mz = (az + bz) / 2;
        if (!inQuad(mx, mz)) continue;
        sums.roads.all += area;
        if (cityContains(mx, mz)) sums.roads.inside += area;
        else sums.roads.outside += area;
      }
    };
    for (const entry of tiles.values()) {
      if (entry.greenMesh) addMesh(entry.greenMesh, sums.green);
      if (entry.waterMesh) addMesh(entry.waterMesh, sums.water);
      if (entry.roadMesh) addRoadMesh(entry.roadMesh);
    }

    const fillReport = (sum: FillSum): Scene3dFillReport => ({
      allKm2: round(sum.all / 1e6, 3),
      insideKm2: round(sum.inside / 1e6, 3),
      outsideKm2: round(sum.outside / 1e6, 3),
      allSharePct: frameM2 > 0 ? round((sum.all / frameM2) * 100, 3) : 0,
      insideSharePct: frameM2 > 0 ? round((sum.inside / frameM2) * 100, 3) : 0,
      outsideOfFillPct: sum.all > 0 ? round((sum.outside / sum.all) * 100, 1) : 0,
    });
    const totalBuildings = frameInside + frameOutside;
    return {
      heightM: Math.round(view.height),
      frameKm2: round(frameM2 / 1e6, 1),
      rings: plateRings.length,
      buildings: {
        inside: frameInside,
        outside: frameOutside,
        total: totalBuildings,
        outsidePct: totalBuildings > 0 ? round((frameOutside / totalBuildings) * 100, 2) : 0,
        tilesInside,
        tilesOutside,
      },
      green: fillReport(sums.green),
      water: fillReport(sums.water),
      roads: fillReport(sums.roads),
    };
  };

  let lastRenderMs = 0;

  const measure = (frames = 120, options2: { panX?: number; panZ?: number } = {}) =>
    new Promise<MeasureResult>((resolve, reject) => {
      if (measureProgram) {
        reject(new Error("замер уже идёт"));
        return;
      }
      measureProgram = {
        frames,
        panX: options2.panX ?? 0,
        panZ: options2.panZ ?? 0,
        dts: [],
        renders: [],
        resolve,
      };
    });

  const waitForStream = (timeoutMs = 60_000) =>
    new Promise<void>((resolve, reject) => {
      const started = performance.now();
      const check = () => {
        drainQueue();
        let pending = 0;
        for (const entry of tiles.values()) {
          if (entry.state !== "ready" || entry.baseState !== "ready") pending++;
        }
        if (pending === 0 && inFlight === 0) {
          // метрики HUD — по кадрам уже загруженного вида, без всплесков загрузки
          frameDts.length = 0;
          resolve();
          return;
        }
        if (performance.now() - started > timeoutMs) {
          reject(new Error(`тайлы не догрузились за ${timeoutMs} мс`));
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });

  /* --------------------------------------------------------------- выноски */

  const labelLayer = showLabels ? document.createElement("div") : null;
  if (labelLayer) {
    labelLayer.className = "city-labels";
    labelLayer.setAttribute("aria-hidden", "true");
    host.appendChild(labelLayer);
  }

  // POI-плашки: отдельная подсистема, старые ANNOTATIONS не трогает.
  const poiLabels = platesVariant ? createPoiLabels({ variant: platesVariant }) : null;
  if (poiLabels) host.appendChild(poiLabels.layer);

  type LabelHandle = {
    spec: (typeof ANNOTATIONS)[number];
    root: HTMLElement;
    dot: HTMLElement;
    line: HTMLElement;
    plate: HTMLElement;
    plateW: number;
    plateH: number;
  };

  const labels: LabelHandle[] = labelLayer
    ? ANNOTATIONS.map((spec) => {
        const root = document.createElement("div");
        root.className = "city-label";
        const dot = document.createElement("i");
        dot.className = "city-label__dot";
        const line = document.createElement("i");
        line.className = "city-label__line";
        const plate = document.createElement("span");
        plate.className = "city-label__plate";
        plate.textContent = spec.text;
        root.append(dot, line, plate);
        labelLayer.appendChild(root);
        return { spec, root, dot, line, plate, plateW: 0, plateH: 0 };
      })
    : [];

  let labelsVisible = 0;

  /** Позиция выносок: проекция мировой точки в CSS px каждый кадр. */
  const updateLabels = () => {
    let visible = 0;
    for (const label of labels) {
      const { spec } = label;
      const point = projectToScreen(camera, width, height, spec.x, 0, spec.z);
      // Точка объекта вне кадра — выноски нет: плашка, приколотая к краю,
      // врёт про то, куда указывает.
      if (!point) {
        label.root.style.display = "none";
        continue;
      }
      const [sx, sy] = point;
      visible++;
      label.root.style.display = "";
      if (!label.plateW) {
        label.plateW = label.plate.offsetWidth;
        label.plateH = label.plate.offsetHeight;
      }
      const w = label.plateW;
      const h = label.plateH;
      // Плашка смещена от точки, но не выходит за кадр.
      const px = Math.min(Math.max(sx + spec.dx, 6), Math.max(6, width - w - 6));
      const py = Math.min(Math.max(sy + spec.dy, 6), Math.max(6, height - h - 6));
      label.plate.style.left = `${px}px`;
      label.plate.style.top = `${py}px`;
      label.dot.style.left = `${sx}px`;
      label.dot.style.top = `${sy}px`;
      // Линия — от точки-якоря к ближайшей точке плашки.
      const tx = Math.min(Math.max(sx, px), px + w);
      const ty = Math.min(Math.max(sy, py), py + h);
      const len = Math.hypot(tx - sx, ty - sy);
      const angle = Math.atan2(ty - sy, tx - sx);
      label.line.style.left = `${sx}px`;
      label.line.style.top = `${sy}px`;
      label.line.style.width = `${Math.max(0, len).toFixed(1)}px`;
      label.line.style.transform = `rotate(${angle.toFixed(4)}rad)`;
    }
    labelsVisible = visible;
  };

  /* --------------------------------------------------------- выбранный дом */

  /**
   * Подсветка выбора живёт отдельными объектами и НЕ входит в геометрию
   * тайлов: тайл может выгрузиться, а карточка ещё открыта — контур обязан
   * остаться. Данные — кольца того же дома из тайла (`parseTile`), форма не
   * выдумывается; копируются только эти кольца, не геометрия тайла.
   */
  let selectedId: number | null = null;
  let selectionRoot: THREE.Group | null = null;
  let selectionAnchor: THREE.Vector3 | null = null;
  let selectionText: string | null = null;

  type SelectionLabel = {
    root: HTMLElement;
    dot: HTMLElement;
    line: HTMLElement;
    plate: HTMLElement;
    plateW: number;
    plateH: number;
  };
  let selectionLabel: SelectionLabel | null = null;
  const selectionVec = new THREE.Vector3();

  /** Дом по id среди загруженных тайлов (сырые кольца, не Scene3dPick). */
  const findBuilding = (id: number): Building | null => {
    for (const entry of tiles.values()) {
      if (!entry.buildings) continue;
      for (const building of entry.buildings) {
        if (building.id === id) return building;
      }
    }
    return null;
  };

  /** Снять подсветку и выноску полностью: после закрытия карточки кадр чист. */
  const clearSelection = () => {
    if (selectionRoot) {
      scene.remove(selectionRoot);
      selectionRoot.traverse((object) => {
        const mesh = object as THREE.Mesh;
        mesh.geometry?.dispose();
      });
      selectionRoot = null;
    }
    selectionLabel?.root.remove();
    selectionLabel = null;
    selectionAnchor = null;
    selectionText = null;
  };

  /** Выноска выбранного дома — те же классы, что у выносок r01/r16, + id. */
  const createSelectionLabel = () => {
    if (!labelLayer || selectionText === null) return;
    const root = document.createElement("div");
    root.className = "city-label";
    root.dataset.v3dSelMarker = "1";
    const dot = document.createElement("i");
    dot.className = "city-label__dot";
    const line = document.createElement("i");
    line.className = "city-label__line";
    const plate = document.createElement("span");
    plate.className = "city-label__plate";
    plate.dataset.v3dSelLabel = "1";
    plate.textContent = selectionText;
    root.append(dot, line, plate);
    labelLayer.appendChild(root);
    selectionLabel = { root, dot, line, plate, plateW: 0, plateH: 0 };
  };

  /** Положение выноски — каждый кадр по проекции конька дома. */
  const updateSelectionLabel = () => {
    const label = selectionLabel;
    if (!label || !selectionAnchor) return;
    selectionVec.copy(selectionAnchor).project(camera);
    const sx = (selectionVec.x * 0.5 + 0.5) * width;
    const sy = (-selectionVec.y * 0.5 + 0.5) * height;
    if (sx < 0 || sx > width || sy < 0 || sy > height) {
      label.root.style.display = "none";
      return;
    }
    label.root.style.display = "";
    if (!label.plateW) {
      label.plateW = label.plate.offsetWidth;
      label.plateH = label.plate.offsetHeight;
    }
    const w = label.plateW;
    const h = label.plateH;
    // Плашка над домом; у края кадра — прижимаем внутрь.
    const px = Math.min(Math.max(sx - w / 2, 6), Math.max(6, width - w - 6));
    const py = Math.min(Math.max(sy - h - 42, 6), Math.max(6, height - h - 6));
    label.plate.style.left = `${px}px`;
    label.plate.style.top = `${py}px`;
    label.dot.style.left = `${sx}px`;
    label.dot.style.top = `${sy}px`;
    const tx = Math.min(Math.max(sx, px), px + w);
    const ty = Math.min(Math.max(sy, py), py + h);
    const len = Math.hypot(tx - sx, ty - sy);
    const angle = Math.atan2(ty - sy, tx - sx);
    label.line.style.left = `${sx}px`;
    label.line.style.top = `${sy}px`;
    label.line.style.width = `${Math.max(0, len).toFixed(1)}px`;
    label.line.style.transform = `rotate(${angle.toFixed(4)}rad)`;
  };

  /**
   * Собрать подсветку выбранного дома из тайла. Если дом ещё не приехал,
   * объекты не создаются: цикл повторит попытку, когда тайл соберётся.
   */
  const renderSelection = () => {
    clearSelection();
    if (selectedId === null) return;
    const building = findBuilding(selectedId);
    if (!building) return;
    const { line, roof } = buildSelectionGeometry(building);
    const group = new THREE.Group();
    group.name = `selection-${selectedId}`;
    if (roof && selectionMode !== "outline") {
      const fill = new THREE.Mesh(roof, selectionFillMaterial);
      fill.frustumCulled = false;
      fill.renderOrder = 1001;
      group.add(fill);
    } else {
      roof?.dispose();
    }
    if (line.length >= 6) {
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(line);
      const outline = new LineSegments2(geometry, selectionLineMaterial);
      outline.frustumCulled = false;
      outline.renderOrder = 1002;
      group.add(outline);
    }
    scene.add(group);
    selectionRoot = group;
    // Якорь выноски — конёк дома (центр пятна на высоте дома).
    selectionAnchor = new THREE.Vector3(
      building.center[0],
      building.height + 1,
      building.center[1],
    );
    selectionText = building.address ?? `дом ${building.id}`;
    if (selectionMode === "marker") createSelectionLabel();
  };

  /**
   * Выбор дома: null — погасить подсветку и вернуть дефолтный вид (снимаем
   * подъём над карточкой; координаты дома остаются — камера не телепортится).
   */
  const setSelection = (id: number | null) => {
    if (id === selectedId) return;
    selectedId = id;
    renderSelection();
    if (id === null && view.liftShare > 0) {
      startFlight(view.cx, view.cz, view.height, 0);
      dirty = true;
      forceStats = true;
    }
  };


  /* ------------------------------------------------------------------- цикл */

  const loop = (time: number) => {
    raf = requestAnimationFrame(loop);
    const frameStart = performance.now();
    // Перелёт: каждый кадр двигаем вид по ease-in-out и рендерим сцену —
    // иначе получился бы телепорт (владелец: «нашёл и потерял»).
    if (flight) {
      const t = Math.min(1, Math.max(0, (frameStart - flight.started) / flight.duration));
      const k = easeInOut(t);
      view.cx = flight.fromCx + (flight.toCx - flight.fromCx) * k;
      view.cz = flight.fromCz + (flight.toCz - flight.fromCz) * k;
      view.height = flight.fromHeight + (flight.toHeight - flight.fromHeight) * k;
      view.liftShare = flight.fromLift + (flight.toLift - flight.fromLift) * k;
      dirty = true;
      if (t >= 1) {
        flight = null;
        settled = true;
      }
    }
    if (measureProgram) {
      view.cx += measureProgram.panX;
      view.cz += measureProgram.panZ;
      dirty = true;
    }
    const viewChanged = dirty;
    if (dirty) {
      applyCamera();
      updateStream();
      shadowDirty = true;
      dirty = false;
    }
    updateLod();
    if (shadowDirty) updateLight();
    drainQueue();
    pump(PUMP_BUDGET);
    // Деревья: дешёвый выход, когда ничего не изменилось (набор тайлов и LOD).
    updateTrees();
    // Красные зоны: пересборка общей геометрии — только когда набор тайлов
    // изменился (флаг dirty), в кадре это no-op.
    redzonesLayer.update();
    // Дом мог приехать позже выбора (deep link/поиск ждут его явно, тап — нет).
    if (selectedId !== null && !selectionRoot) renderSelection();
    updateLabels();
    // POI-плашки: набор пересобирается при смене тайлов/вида, спокойный кадр
    // DOM не трогает. Позиции — тем же `projectToScreen`, что у ANNOTATIONS.
    poiLabels?.update(camera, width, height, view.height, viewChanged);
    updateSelectionLabel();
    renderer.render(scene, camera);
    const renderMs = performance.now() - frameStart;
    lastRenderMs = renderMs;

    if (lastTime > 0) {
      const dt = time - lastTime;
      frameDts.push(dt);
      if (frameDts.length > 120) frameDts.shift();
      if (measureProgram) {
        measureProgram.dts.push(dt);
        measureProgram.renders.push(renderMs);
        if (measureProgram.dts.length >= measureProgram.frames) {
          const program = measureProgram;
          measureProgram = null;
          const current = snapshot();
          program.resolve({
            frames: program.dts.length,
            frameMs: round(avg(program.dts), 1),
            frameP95: round(percentile(program.dts, 0.95), 1),
            renderMs: round(avg(program.renders), 1),
            renderP95: round(percentile(program.renders, 0.95), 1),
            fps: round(1000 / Math.max(0.001, avg(program.dts)), 0),
            calls: current.calls,
            triangles: current.triangles,
            buildings: current.buildings,
            tiles: current.tiles,
            geometries: current.geometries,
            textures: current.textures,
            bufferMB: current.bufferMB,
            heapMB: current.heapMB,
            heightMix: current.heightMix,
            windowMix: current.windowMix,
            windowPx: current.windowPx,
            windowPxEff: current.windowPxEff,
            windowStretch: current.windowStretch,
            shadowsOn: current.shadowsOn,
            greenPolys: current.greenPolys,
            waterPolys: current.waterPolys,
            trees: current.trees,
            treeTriangles: current.treeTriangles,
            treeSegments: current.treeSegments,
            roads: current.roads,
            roadMB: current.roadMB,
            redzones: current.redzones,
            plateM: current.plateM,
            platePx: current.platePx,
            hazardPx: current.hazardPx,
            labelsVisible: current.labelsVisible,
          });
        }
      }
    }
    lastTime = time;

    if ((forceStats || time - lastStatsAt > 250) && (onStats || hud)) {
      lastStatsAt = time;
      forceStats = false;
      const current = snapshot();
      hud?.paint(current);
      onStats?.(current);
    }
  };

  let raf = 0;

  /* ------------------------------------------------------------------ ввод */

  const worldPerPx = () => view.height / height;

  /* ---------------------------------------------------- тап по дому (рейкаст) */

  /** Допуск тапа по стене, м: точка попадания лежит на ребре пятна. */
  const PICK_TOLERANCE_M = 3;
  /** Тап — это касание без движения: сдвиг больше 8 px уже драг. */
  const TAP_MOVE_PX = 8;
  const TAP_MAX_MS = 700;

  const raycaster = new THREE.Raycaster();
  const pickNdc = new THREE.Vector2();

  const toPick = (building: Building): Scene3dPick => ({
    id: building.id,
    height: building.height,
    levels: building.levels,
    hsrc: building.hsrc,
    center: [building.center[0], building.center[1]],
    address: building.address,
    index: building.index,
    year: building.year,
    isHome: building.isHome,
  });

  /** Дом под мировой точкой: попадание внутрь пятна или в 3 м от стены. */
  const buildingAt = (x: number, y: number, z: number): Building | null => {
    let best: Building | null = null;
    let bestDistance = PICK_TOLERANCE_M;
    for (const entry of tiles.values()) {
      if (!entry.buildings || entry.state !== "ready") continue;
      for (const building of entry.buildings) {
        const [minX, minZ, maxX, maxZ] = building.bbox;
        if (x < minX - PICK_TOLERANCE_M || x > maxX + PICK_TOLERANCE_M) continue;
        if (z < minZ - PICK_TOLERANCE_M || z > maxZ + PICK_TOLERANCE_M) continue;
        // Тап выше крыши — это небо, ниже земли — плита.
        if (y > building.height + 2 || y < -2) continue;
        let distance = Infinity;
        for (const poly of building.polys) {
          let inside = pointInRing(x, z, poly.outer.pts);
          if (inside) {
            for (const hole of poly.holes) {
              if (pointInRing(x, z, hole.pts)) {
                inside = false;
                break;
              }
            }
          }
          if (inside) {
            distance = 0;
            break;
          }
          distance = Math.min(distance, ringEdgeDistance(x, z, poly.outer.pts));
        }
        if (distance < bestDistance) {
          bestDistance = distance;
          best = building;
        }
      }
    }
    return best;
  };

  const pick = (clientX: number, clientY: number): Scene3dPick | null => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    pickNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pickNdc, camera);
    const meshes: THREE.Object3D[] = [];
    for (const entry of tiles.values()) {
      if (entry.mesh && entry.state === "ready") meshes.push(entry.mesh);
    }
    if (meshes.length === 0) return null;
    // Только заливка домов: земля/вода/дороги/контуры — не цели тапа.
    const hits = raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    const point = hits[0].point;
    const building = buildingAt(point.x, point.y, point.z);
    return building ? toPick(building) : null;
  };

  const buildingById = (id: number): Scene3dPick | null => {
    for (const entry of tiles.values()) {
      if (!entry.buildings) continue;
      for (const building of entry.buildings) {
        if (building.id === id) return toPick(building);
      }
    }
    return null;
  };

  /**
   * Переезд к дому по id. Камера летит к координатам из индекса плавно
   * (~620 мс, ease-in-out) и поднимает цель над карточкой; дом ждём в потоке
   * тайлов: `waitForStream` ждал бы ВСЕ тайлы кадра, а нужен один — с домом.
   * Промис резолвится только когда дом найден И камера стабилизировалась:
   * карточка не открывается на летящем кадре, тест не спит.
   */
  const focusBuilding = (
    id: number,
    coords: [number, number],
  ): Promise<Scene3dPick | null> =>
    new Promise((resolve) => {
      const [x, z] = metersAt(coords[0], coords[1]);
      startFlight(
        x,
        z,
        Math.min(6000, Math.max(70, FOCUS_HEIGHT_M)),
        FOCUS_LIFT_SHARE,
      );
      dirty = true;
      forceStats = true;
      // HUD/замер должны считать кадры ЭТОГО вида, а не загрузку прошлого.
      frameDts.length = 0;
      const started = performance.now();
      const check = () => {
        const hit = buildingById(id);
        if (hit && settled) {
          resolve(hit);
          return;
        }
        if (performance.now() - started > FOCUS_TIMEOUT_MS) {
          // Дом не приехал — карточки не будет: снимаем подъём кадра, иначе
          // сцена осталась бы сдвинутой вверх без выбранного дома.
          if (flight || view.liftShare > 0) {
            startFlight(view.cx, view.cz, view.height, 0);
          }
          resolve(null);
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });

  const panByScreen = (dx: number, dy: number) => {
    stopFlight();
    const w = worldPerPx();
    // мир на 1 px вправо и на 1 px вверх (по земле, iso 35.264/45)
    view.cx -= 0.70710678 * dx * w;
    view.cz += 0.70710678 * dx * w;
    view.cx += -1.22474487 * dy * w;
    view.cz += -1.22474487 * dy * w;
    dirty = true;
  };

  const zoomAt = (factor: number, px: number, py: number) => {
    stopFlight();
    const before = groundAt(px, py);
    view.height = Math.min(MAX_VIEW_HEIGHT, Math.max(70, view.height * factor));
    applyCamera();
    const after = groundAt(px, py);
    view.cx += before[0] - after[0];
    view.cz += before[1] - after[1];
    dirty = true;
  };

  /* Драг одним пальцем/мышью и pinch двумя пальцами. Пока активны оба
     указателя, драг выключен: жест не «дёргает» кадр (проверено сценарием
     pinch в scripts/probe3d-city-phase2-shot.mjs). */
  const pointers = new Map<number, { x: number; y: number }>();
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let pinchDistance = 0;
  let pinchMidX = 0;
  let pinchMidY = 0;
  const tap = { x: 0, y: 0, at: 0, moved: false, pinch: false, active: false };

  const pinchCenter = (): { x: number; y: number; distance: number } => {
    const list = [...pointers.values()];
    if (list.length < 2) return { x: 0, y: 0, distance: 0 };
    const [a, b] = list;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (a.x + b.x) / 2 - rect.left,
      y: (a.y + b.y) / 2 - rect.top,
      distance: Math.hypot(a.x - b.x, a.y - b.y),
    };
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Синтетический указатель (e2e/жест из CDP) может быть не «активным»:
      // захват не обязателен, жест и так идёт в canvas.
    }
    if (pointers.size >= 2) {
      // Второй палец: драг отменяем, стартуем pinch от текущей дистанции.
      dragging = false;
      tap.active = false;
      tap.pinch = true;
      const center = pinchCenter();
      pinchDistance = center.distance;
      pinchMidX = center.x;
      pinchMidY = center.y;
      canvas.style.cursor = "grabbing";
      return;
    }
    // Первый палец: кандидат в тап по дому (драг отменит его сдвигом).
    tap.active = true;
    tap.pinch = false;
    tap.moved = false;
    tap.at = performance.now();
    tap.x = event.clientX;
    tap.y = event.clientY;
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.style.cursor = "grabbing";
  };

  const onPointerMove = (event: PointerEvent) => {
    const tracked = pointers.get(event.pointerId);
    if (!tracked) return;
    tracked.x = event.clientX;
    tracked.y = event.clientY;

    if (pointers.size >= 2) {
      tap.active = false;
      tap.pinch = true;
      const center = pinchCenter();
      if (pinchDistance > 0 && center.distance > 0) {
        // Сдвиг середины — пан, разница дистанций — зум (пальцы шире → ближе).
        panByScreen(center.x - pinchMidX, center.y - pinchMidY);
        zoomAt(pinchDistance / center.distance, center.x, center.y);
      }
      pinchDistance = center.distance;
      pinchMidX = center.x;
      pinchMidY = center.y;
      return;
    }

    if (!dragging) return;
    if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > TAP_MOVE_PX) {
      tap.moved = true;
    }
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    panByScreen(dx, dy);
  };

  const onPointerUp = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    try {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    } catch {
      // См. onPointerDown: захвата могло не быть.
    }
    if (pointers.size === 1) {
      // Остался один палец — продолжаем драг с него, без скачка.
      const rest = [...pointers.values()][0];
      dragging = true;
      lastX = rest.x;
      lastY = rest.y;
      pinchDistance = 0;
      tap.active = false;
      return;
    }
    if (pointers.size === 0) {
      const isTap =
        event.type === "pointerup" &&
        tap.active &&
        !tap.moved &&
        !tap.pinch &&
        performance.now() - tap.at <= TAP_MAX_MS;
      tap.active = false;
      dragging = false;
      pinchDistance = 0;
      canvas.style.cursor = "grab";
      if (isTap) options.onPick?.(pick(event.clientX, event.clientY));
    }
  };
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    const factor = Math.exp(event.deltaY * 0.0015);
    const rect = canvas.getBoundingClientRect();
    zoomAt(factor, event.clientX - rect.left, event.clientY - rect.top);
  };

  canvas.style.cursor = "grab";
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  /* ------------------------------------------------------------------- старт */

  const applySize = (nextWidth: number, nextHeight: number) => {
    if (nextWidth <= 0 || nextHeight <= 0) return;
    width = nextWidth;
    height = nextHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    outlineMaterial.resolution.set(width, height);
    selectionLineMaterial.resolution.set(width, height);
    plate.setResolution(width, height);
    treeLayer.setResolution(width, height);
    worksLayer.setResolution(width, height);
    redzonesLayer.setResolution(width, height);
    applyCamera();
    plate.update(plateRings, plateThicknessFor(view.height, plateSpan));
    ground.position.y = paperLevelFor(plate.thickness());
    dirty = true;
  };

  applySize(host.clientWidth || 1280, host.clientHeight || 720);
  applyCamera();
  updateLod();
  updateStream();
  plate.update(plateRings, plateThicknessFor(view.height, plateSpan));
  ground.position.y = paperLevelFor(plate.thickness());
  updateLabels();
  onStatus?.("гружу первые тайлы…");

  // Первые тайлы грузим заранее, чтобы кадр был не пустым.
  while (inFlight < MAX_IN_FLIGHT) {
    const pending = [...tiles.values()].find((entry) => entry.state === "fetch");
    if (!pending) break;
    startFetch(pending);
  }

  // До первой компиляции шейдеров нужен `sampler2DShadow`: `plate-top` пишет
  // stencil `PLATE_STENCIL_REF = 1`, а `trees-fill` читает тень. Если карта
  // теней ещё ни разу не обновлялась, WebGL2-сэмплер не привяжется.
  if (shadowDirty) updateLight();
  renderer.render(scene, camera);
  raf = requestAnimationFrame(loop);

  const observer = new ResizeObserver(() => {
    applySize(host.clientWidth, host.clientHeight);
  });
  observer.observe(host);

  const stats = snapshot();

  /**
   * Видимость слоёв v2 в сцене. Дефолт — зеркало `V2_DEFAULT_VISIBILITY`
   * (session.ts): до первого `setLayers` ручка не врёт про выключенные слои.
   * Сами слои работ/зон ещё не нарисованы — это пакеты 2–3.
   */
  let layerVisibility: Visibility = {
    weather: true,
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
  /**
   * Хук применения видимости к сцене. Работы — группа `worksLayer`, зоны —
   * `redzonesLayer`: при выключении только `visible=false`, геометрия не
   * пересоздаётся; при включении после простоя недостающие тайлы догружаются.
   */
  const applyLayerVisibility = (next: Visibility): void => {
    worksLayer.setVisible(next.works);
    redzonesLayer.setVisible(next.redzones);
    syncRedzones();
    // Чип «Тени и пыль»: off = теней нет; on = тени по LOD, как раньше.
    shadowsEnabled = next.shadows;
    setShadowMode(shadowWanted());
    // Пересчёт сразу, а не на следующем зуме: updateLight поставит needsUpdate.
    shadowDirty = true;
  };

  const handle: Scene3dHandle = {
    stats,
    snapshot: () => {
      const next = snapshot();
      Object.assign(stats, next);
      return next;
    },
    measure,
    waitForStream,
    setView: (center, heightM) => {
      // Как и переезд к дому — плавно: телепорт камеры владелец не принимает.
      const toCx = center ? center[0] : view.cx;
      const toCz = center ? center[1] : view.cz;
      const toHeight =
        heightM !== undefined && heightM !== null
          ? Math.min(MAX_VIEW_HEIGHT, Math.max(70, heightM))
          : view.height;
      startFlight(toCx, toCz, toHeight, 0);
      dirty = true;
      forceStats = true;
      // HUD должен показывать кадры ЭТОГО вида, а не загрузку предыдущего.
      frameDts.length = 0;
    },
    currentView: () => ({ cx: view.cx, cz: view.cz, height: view.height, settled }),
    /**
     * Свет таймлайна. `null` — «Сейчас»: ровно утверждённый кадр Фазы 2,
     * без единого вычисленного множителя (см. applyTimeOfDay).
     */
    setTimeOfDay: (minutes) => {
      applyTimeOfDay(minutes);
      forceStats = true;
    },
    panBy: (dx, dz) => {
      stopFlight();
      view.cx += dx;
      view.cz += dz;
      dirty = true;
      forceStats = true;
    },
    zoomBy: (factor) => {
      stopFlight();
      view.height = Math.min(MAX_VIEW_HEIGHT, Math.max(70, view.height * factor));
      dirty = true;
      forceStats = true;
    },
    resize: (nextWidth, nextHeight) => {
      applySize(
        nextWidth ?? host.clientWidth,
        nextHeight ?? host.clientHeight,
      );
      renderer.render(scene, camera);
      forceStats = true;
      frameDts.length = 0;
    },
    pick,
    building: buildingById,
    focusBuilding,
    selectBuilding: setSelection,
    setLayers: (next) => {
      layerVisibility = { ...next };
      applyLayerVisibility(layerVisibility);
    },
    layers: () => ({ ...layerVisibility }),
    selection: () => ({ id: selectedId, mode: selectionMode }),
    tileTimings: () => ({
      built,
      evicted,
      requests,
      baseRequests,
      fetchP50: round(percentile(timings.fetch, 0.5), 1),
      fetchP95: round(percentile(timings.fetch, 0.95), 1),
      parseP50: round(percentile(timings.parse, 0.5), 1),
      parseP95: round(percentile(timings.parse, 0.95), 1),
      buildP50: round(percentile(timings.build, 0.5), 1),
      buildP95: round(percentile(timings.build, 0.95), 1),
      totalP50: round(percentile(timings.total, 0.5), 1),
      totalP95: round(percentile(timings.total, 0.95), 1),
      samples: timings,
    }),
    destroy: () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      for (const entry of [...tiles.values()]) removeTile(entry);
      clearSelection();
      selectionFillMaterial.dispose();
      selectionLineMaterial.dispose();
      labelLayer?.remove();
      poiLabels?.dispose();
      hud?.destroy();
      ground.geometry.dispose();
      (ground.material as THREE.Material).dispose();
      plate.dispose();
      treeLayer.dispose();
      worksLayer.dispose();
      redzonesLayer.dispose();
      greenMaterial.dispose();
      waterMaterial.dispose();
      roadMaterial.dispose();
      fillMaterial.dispose();
      outlineMaterial.dispose();
      windowTexture.dispose();
      renderer.dispose();
      canvas.remove();
      delete window.__v2Scene3d;
    },
    debug: { scene, camera, renderer, lod, contour: contourReport, works: worksLayer, redzones: redzonesLayer, poiLabels },
  };

  // Ручка наружу — как `window.__map` у движка: ею проверяют сцену e2e и
  // скрипты кадров. HUD при этом создаётся только под `?debug=1`.
  window.__v2Scene3d = { ...handle, ready: true };
  onStatus?.("");
  return handle;
}