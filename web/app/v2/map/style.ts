// ── V2 · MAP PROTOTYPE · стиль «чертёжный, светлый» ────────────────────────
//
// Style JSON без единого 3D-объёма, тени и полутона:
//   · земля/вода/зелень/здания — плоские заливки, контур ровно 1 px;
//   · дороги — белое полотно в кайме #8A8A85 толщиной 1,2 px на сторону;
//   · стройки и красные зоны — только контур #E21E28, без заливки;
//   · подписи — symbol-слой с локальным шрифтом (font-faces ниже), чёрный
//     текст на бумажной плашке, кегль 12,5–13 px, без halo;
//   · POI — маленькие квадратные плашки 22 px с силуэтом.
//
// Модуль «чистый»: типы maplibre только как типы, поэтому e2e может
// разобрать его без браузера. Адреса PMTiles берутся из v1-модуля tiles.ts
// как есть (значения не меняются), а к сайту приклеиваются базовым путём.
import type {
  FilterSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from "maplibre-gl";
import { BASEMAP_URL, BUILDINGS_URL, OVERLAYS_URL } from "../../map/tiles";
import { BASE_PATH, LABEL, V2_MAP as C, V2MAP_VIEW } from "./tokens";

/** pmtiles:// URL от корня сайта, а не от страницы (/v2/map/). */
function pmtilesUrl(path: string, siteRoot: string): string {
  return `pmtiles://${new URL(path, siteRoot).href}`;
}

/**
 * Шрифты подписей живут локально (public/fonts): MapLibre 6 умеет рисовать
 * глифы из обычного woff2 через `font-faces` — глиф-сервер не нужен вовсе.
 * unicode-range повторяет @font-face из tokens.css, чтобы кириллица не
 * пыталась взяться из латинского файла.
 */
export function v2FontFaces(siteRoot: string) {
  return {
    [LABEL.font]: [
      {
        url: new URL(`${BASE_PATH}/fonts/MartianMono-400-cyrillic.woff2`, siteRoot).href,
        "unicode-range": [
          "U+0301",
          "U+0400-045F",
          "U+0490-0491",
          "U+04B0-04B1",
          "U+2116",
        ],
      },
      {
        url: new URL(`${BASE_PATH}/fonts/MartianMono-400-latin.woff2`, siteRoot).href,
      },
    ],
  };
}

// ── Дороги ────────────────────────────────────────────────────────────────
// Ширины — в экранных пикселях. Кайма шире полотна на 2,4 px, то есть
// ровно 1,2 px на сторону: при любом зуме это «линия в 1 px», а не заливка.
const CASING = 2.4;

type RoadGroup = {
  id: string;
  minzoom: number;
  classes: string[];
  /** [zoom, ширина полотна] */
  stops: [number, number][];
};

const ROAD_GROUPS: RoadGroup[] = [
  {
    id: "motorway",
    minzoom: 0,
    classes: ["motorway", "motorway_link", "trunk", "trunk_link"],
    stops: [
      [9, 1.2],
      [12, 2],
      [14, 3.2],
      [16, 5.2],
      [18, 8.5],
    ],
  },
  {
    id: "primary",
    minzoom: 10,
    classes: ["primary", "primary_link"],
    stops: [
      [11, 1.3],
      [13, 2.1],
      [15, 3.4],
      [17, 6],
    ],
  },
  {
    id: "secondary",
    minzoom: 11,
    classes: ["secondary", "secondary_link"],
    stops: [
      [11, 1.2],
      [13, 2],
      [15, 3.2],
      [17, 5.6],
    ],
  },
  {
    id: "tertiary",
    minzoom: 12.5,
    classes: ["tertiary", "tertiary_link"],
    stops: [
      [13, 1.1],
      [15, 2.4],
      [17, 4.4],
    ],
  },
  {
    id: "minor",
    minzoom: 14,
    classes: [
      "residential",
      "unclassified",
      "living_street",
      "road",
      "service",
      "pedestrian",
    ],
    stops: [
      [14, 0.9],
      [16, 1.9],
      [18, 3.6],
    ],
  },
];

/** Плоский фильтр по классу дороги — как BM_ROADCLASS в v1, но без копипасты. */
function roadFilter(classes: string[]): FilterSpecification {
  return [
    "all",
    ["==", ["get", "layer"], "road"],
    ["match", ["get", "roadclass"], classes, true, false],
  ] as unknown as FilterSpecification;
}

function widthExpr(stops: [number, number][], add = 0) {
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    ...stops.flatMap(([zoom, width]) => [zoom, width + add]),
  ] as never;
}

/** Базовый слой: только заливки и линии. Символы добавляются после картинок. */
export function v2BaseLayers(): LayerSpecification[] {
  const layers: LayerSpecification[] = [
    {
      id: "v2-land",
      type: "background",
      paint: { "background-color": C.land },
    },
    {
      id: "v2-green",
      type: "fill",
      source: "basemap",
      "source-layer": "green",
      filter: ["==", ["get", "layer"], "green"] as never,
      paint: {
        "fill-color": C.green,
        "fill-outline-color": C.line,
      },
    },
    {
      id: "v2-water",
      type: "fill",
      source: "basemap",
      "source-layer": "water",
      filter: ["==", ["get", "layer"], "water"] as never,
      paint: {
        "fill-color": C.water,
        "fill-outline-color": C.line,
      },
    },
    {
      // Москва-река в OSM — осевая линия; печатаем её лентой с каймой 1 px.
      id: "v2-river-casing",
      type: "line",
      source: "basemap",
      "source-layer": "river",
      filter: ["==", ["get", "layer"], "river"] as never,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": C.line,
        "line-width": widthExpr(
          [
            [12, 4],
            [13, 9],
            [14, 17],
            [15, 31],
            [16, 59],
            [17, 112],
          ],
          CASING,
        ),
      },
    },
    {
      id: "v2-river",
      type: "line",
      source: "basemap",
      "source-layer": "river",
      filter: ["==", ["get", "layer"], "river"] as never,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": C.water,
        "line-width": widthExpr([
          [12, 4],
          [13, 9],
          [14, 17],
          [15, 31],
          [16, 59],
          [17, 112],
        ]),
      },
    },
    {
      // Ручей — одна тёмная волосяная линия: на чертеже вода показана контуром.
      id: "v2-waterway",
      type: "line",
      source: "basemap",
      "source-layer": "waterway",
      filter: ["==", ["get", "layer"], "waterway"] as never,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": C.line,
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.8, 16, 1.4] as never,
      },
    },
  ];

  // Каймы — все подряд, потом полотна: иначе кайма соседа ложится поверх
  // белого полотна и дорога «сереет» на перекрёстках.
  for (const group of ROAD_GROUPS) {
    layers.push({
      id: `v2-road-casing-${group.id}`,
      type: "line",
      source: "basemap",
      "source-layer": "road",
      minzoom: group.minzoom,
      filter: roadFilter(group.classes),
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": C.roadCasing,
        "line-width": widthExpr(group.stops, CASING),
      },
    });
  }
  for (const group of ROAD_GROUPS) {
    layers.push({
      id: `v2-road-${group.id}`,
      type: "line",
      source: "basemap",
      "source-layer": "road",
      minzoom: group.minzoom,
      filter: roadFilter(group.classes),
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": C.road,
        "line-width": widthExpr(group.stops),
      },
    });
  }

  layers.push(
    {
      // Здание — плоская плашка с контуром. Ни высот, ни крыш, ни теней.
      id: "v2-buildings",
      type: "fill",
      source: "buildings",
      "source-layer": "buildings",
      minzoom: 13,
      paint: {
        "fill-color": C.building,
        "fill-outline-color": C.line,
      },
    },
    {
      // Стройки, красные зоны, ж/д — только контур: заливки нет ни на грамм.
      id: "v2-redzones",
      type: "line",
      source: "overlays",
      "source-layer": "redzones",
      minzoom: 11,
      filter: [
        "in",
        ["get", "kind"],
        ["literal", ["road", "railway", "construction", "industrial"]],
      ] as never,
      layout: { "line-cap": "butt", "line-join": "miter" },
      paint: {
        "line-color": C.danger,
        // Стройки и промзоны — контур 1,5 px; красные зоны вдоль улиц и ж/д —
        // волосяные 1 px, иначе город тонет в красной паутине.
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          11,
          ["match", ["get", "kind"], ["construction", "industrial"], 1.2, 0.8],
          15,
          ["match", ["get", "kind"], ["construction", "industrial"], 1.5, 1],
        ] as never,
        "line-opacity": 1,
      },
    },
  );

  return layers;
}

/**
 * Символы: POI-плашки, цель и подписи. Добавляются после того, как в карту
 * зарегистрированы картинки плашек (см. plates.ts) — иначе MapLibre ругается
 * на отсутствующие изображения в первом же кадре.
 */
export function v2SymbolLayers(): LayerSpecification[] {
  const plateLayout = {
    "icon-image": "v2-label-plate",
    "icon-text-fit": "both" as const,
    "icon-text-fit-padding": [3, 5, 3, 5] as [number, number, number, number],
    "icon-allow-overlap": false,
    "icon-ignore-placement": false,
    "text-allow-overlap": false,
    "text-ignore-placement": false,
    "text-padding": 2,
  };

  return [
    {
      id: "v2-poi",
      type: "symbol",
      source: "overlays",
      "source-layer": "poi",
      minzoom: 13.5,
      filter: [
        "in",
        ["get", "type"],
        ["literal", ["school", "kindergarten", "park", "shop", "subway_entrance"]],
      ] as never,
      layout: {
        "icon-image": [
          "match",
          ["get", "type"],
          "school",
          "v2-poi-school",
          "kindergarten",
          "v2-poi-kindergarten",
          "park",
          "v2-poi-park",
          "shop",
          "v2-poi-shop",
          "subway_entrance",
          "v2-poi-subway_entrance",
          "v2-poi-park",
        ] as never,
        "icon-size": 1,
        // Плашки маленькие и несут смысл по одной — пусть стоят все, как
        // квадратные маркеры на чертеже.
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "icon-padding": 1,
      },
    },
    {
      // Цель кадра: красная плашка, к ней привязан ярлык-таб в чроме.
      id: "v2-target",
      type: "symbol",
      source: "target",
      layout: {
        "icon-image": "v2-target-plate",
        "icon-size": 1,
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    },
    {
      id: "v2-label-park",
      type: "symbol",
      source: "basemap",
      "source-layer": "green",
      minzoom: 14,
      filter: [
        "all",
        ["==", ["get", "layer"], "green"],
        ["==", ["get", "class"], "park"],
        ["has", "name"],
      ] as never,
      layout: {
        ...plateLayout,
        "text-field": ["get", "name"] as never,
        "text-font": [LABEL.font],
        "text-size": LABEL.parkPx,
        "text-max-width": 10,
        "text-line-height": 1.1,
        "text-transform": "none",
      },
      paint: { "text-color": C.ink, "text-opacity": 1 },
    },
    {
      id: "v2-label-water",
      type: "symbol",
      source: "basemap",
      "source-layer": "water",
      minzoom: 13.5,
      filter: ["all", ["has", "name"]] as never,
      layout: {
        ...plateLayout,
        "text-field": ["get", "name"] as never,
        "text-font": [LABEL.font],
        "text-size": LABEL.waterPx,
        "text-max-width": 10,
        "text-line-height": 1.1,
      },
      paint: { "text-color": C.ink, "text-opacity": 1 },
    },
    {
      id: "v2-label-river",
      type: "symbol",
      source: "basemap",
      "source-layer": "river",
      minzoom: 12.5,
      filter: ["all", ["has", "name"]] as never,
      layout: {
        ...plateLayout,
        "symbol-placement": "line",
        "text-field": ["get", "name"] as never,
        "text-font": [LABEL.font],
        "text-size": LABEL.waterPx,
        "text-rotation-alignment": "map",
        "text-pitch-alignment": "viewport",
        "symbol-spacing": 560,
        "text-max-angle": 30,
      },
      paint: { "text-color": C.ink, "text-opacity": 1 },
    },
    {
      // Улицы: чёрный текст на бумажной плашке, обычный регистр, без halo.
      id: "v2-label-street",
      type: "symbol",
      source: "basemap",
      "source-layer": "road",
      minzoom: 14,
      filter: [
        "all",
        ["==", ["get", "layer"], "road"],
        ["has", "name"],
        ["match", ["get", "class"], ["major", "minor"], true, false],
      ] as never,
      layout: {
        ...plateLayout,
        "symbol-placement": "line",
        "text-field": ["get", "name"] as never,
        "text-font": [LABEL.font],
        "text-size": LABEL.streetPx,
        "text-rotation-alignment": "map",
        "text-pitch-alignment": "viewport",
        "symbol-spacing": 240,
        "text-max-angle": 35,
        "text-line-height": 1.1,
      },
      paint: { "text-color": C.ink, "text-opacity": 1 },
    },
  ];
}

/**
 * Стартовый стиль карты: земля, вода, зелень, дороги, здания, красные зоны.
 * Символы кладутся отдельно (v2SymbolLayers) — после картинок плашек.
 * Локальные шрифты объявлены здесь же: MapLibre рисует подписи из woff2.
 */
export function v2BaseStyle(siteRoot: string): StyleSpecification {
  const point = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: V2MAP_VIEW.centre.target },
        properties: {},
      },
    ],
  };
  const sources: Record<string, SourceSpecification> = {
    basemap: {
      type: "vector",
      // Тайлы нарезаны до z14: выше MapLibre делает overzoom загруженного z14.
      url: pmtilesUrl(BASEMAP_URL, siteRoot),
      minzoom: 6,
      maxzoom: 14,
    },
    buildings: {
      type: "vector",
      url: pmtilesUrl(BUILDINGS_URL, siteRoot),
      minzoom: 9,
      maxzoom: 14,
    },
    overlays: {
      type: "vector",
      url: pmtilesUrl(OVERLAYS_URL, siteRoot),
      minzoom: 8,
      maxzoom: 14,
    },
    target: { type: "geojson", data: point as never },
  };
  return {
    version: 8,
    name: "PULS-MSK · V2 · MAP",
    "font-faces": v2FontFaces(siteRoot) as never,
    sources,
    layers: v2BaseLayers(),
  };
}
