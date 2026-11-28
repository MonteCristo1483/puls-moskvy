"use client";

// ── V2 · MAP PROTOTYPE · экран ─────────────────────────────────────────────
//
// Кадр-решение, а не продукт: настоящая карта Москвы на локальных PMTiles,
// поднятая этим компонентом самостоятельно (v1-движок app/map/engine.ts и
// app/map.tsx не используются). Вокруг карты — минимум чрома: тёмная
// служебная полоса с hazard-лентой, ярлык-таб цели поверх карты и тёмная
// плашка-легенда снизу.
//
// Карта интерактивна (пан/зум) и остаётся север-вверх: pitch 0, вращение
// выключено — это «оттиск», а не 3D-сцена.
import { useCallback, useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";
import { addPlateImages } from "./plates";
import { v2BaseStyle, v2SymbolLayers } from "./style";
import { BASE_PATH, V2_MAP as C, V2MAP_VIEW } from "./tokens";
import "./v2map.css";

// Протокол pmtiles регистрируется один раз за жизнь вкладки. Handler — тот же
// приём, что в v1-движке: json/string отдаём как есть, тайл — копией буфера,
// потому что MapLibre передаёт ArrayBuffer в worker через transfer и
// отсоединяет его.
let pmtilesProtocolReady = false;

function ensurePmtilesProtocol() {
  if (pmtilesProtocolReady) return;
  const protocol = new Protocol();
  maplibregl.addProtocol("pmtiles", async (params) => {
    if (params.type === "json" || params.type === "string") {
      const res = await protocol.tile(
        { url: params.url, type: params.type } as never,
        new AbortController(),
      );
      return { data: res.data as never };
    }
    const res = await protocol.tile(
      { url: params.url, type: "arrayBuffer" } as never,
      new AbortController(),
    );
    const raw = res.data as ArrayBuffer | Uint8Array;
    const data =
      raw instanceof Uint8Array
        ? raw.slice().buffer
        : (raw as ArrayBuffer).slice(0);
    return { data };
  });
  pmtilesProtocolReady = true;
}

/** На широком кадре чуть отходим: иначе десктоп показывает слишком мелкий шаг. */
function zoomForWidth(width: number): number {
  return width < 720 ? V2MAP_VIEW.centre.zoom : V2MAP_VIEW.centre.zoom - 0.2;
}

const LEGEND = [
  { key: "water", label: "ВОДА", hex: C.water, kind: "fill" as const },
  { key: "green", label: "ЗЕЛЕНЬ", hex: C.green, kind: "fill" as const },
  { key: "works", label: "СТРОЙКИ", hex: C.danger, kind: "outline" as const },
  { key: "target", label: "ЦЕЛЬ", hex: C.danger, kind: "target" as const },
];

export default function V2MapScreen() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const siteRoot = `${window.location.origin}${BASE_PATH}/`;
    maplibregl.setWorkerUrl(`${BASE_PATH}/maplibre-gl-worker.mjs`);
    ensurePmtilesProtocol();

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container,
        style: v2BaseStyle(siteRoot),
        center: V2MAP_VIEW.centre.center,
        zoom: zoomForWidth(container.clientWidth),
        pitch: 0,
        bearing: 0,
        maxPitch: 0,
        minZoom: 10,
        maxZoom: 18,
        // Тайлы появляются сразу, без 300-мс «всплытия» по одному.
        fadeDuration: 0,
        attributionControl: false,
        dragRotate: false,
        touchPitch: false,
        renderWorldCopies: false,
        // На 1× мониторах без сглаживания рвутся волосяные контуры; на
        // телефонах DPR ≥ 2 и так сглаживает, там экономим GPU.
        canvasContextAttributes: {
          antialias: window.devicePixelRatio < 1.5,
        },
        maxTileCacheSize: 400,
        maxTileCacheZoomLevels: 6,
      });
    } catch (e) {
      console.error("Карта v2 не создалась:", e);
      setError("WebGL2 недоступен — кадр карты не собрался.");
      return;
    }

    mapRef.current = map;
    (window as unknown as { __v2map?: maplibregl.Map }).__v2map = map;

    // Символы — только после регистрации картинок плашек, иначе первый кадр
    // ругается на отсутствующие изображения.
    map.on("load", () => {
      addPlateImages(map);
      for (const layer of v2SymbolLayers()) map.addLayer(layer);
    });

    // Ярлык-таб (как PRM-01 на плите): бумажная карточка на чёрной ножке,
    // привязанная к цели кадра. pointer-events: none — панорамирование
    // проходит сквозь неё.
    const tag = document.createElement("div");
    tag.className = "v2map-tag";
    const tab = document.createElement("span");
    tab.className = "v2map-tag__tab";
    tab.textContent = "PRM-01";
    const body = document.createElement("span");
    body.className = "v2map-tag__body";
    const title = document.createElement("span");
    title.className = "v2map-tag__title";
    title.textContent = V2MAP_VIEW.centre.label;
    const spec = document.createElement("span");
    spec.className = "v2map-tag__spec";
    // Координаты печатаем из токенов, а не руками: таб не может разойтись
    // с точкой, к которой он привязан.
    spec.textContent = `ЦЕЛЬ · ${V2MAP_VIEW.centre.target[1].toFixed(4)} / ${V2MAP_VIEW.centre.target[0].toFixed(4)}`;
    body.append(title, spec);
    tag.append(tab, body);

    markerRef.current = new maplibregl.Marker({
      element: tag,
      // Таб растёт вправо от цели: у левого края кадра он не обрезается.
      anchor: "bottom-left",
      offset: [4, -14],
      pitchAlignment: "viewport",
    })
      .setLngLat(V2MAP_VIEW.centre.target)
      .addTo(map);

    return () => {
      markerRef.current?.remove();
      markerRef.current = null;
      mapRef.current = null;
      const win = window as unknown as { __v2map?: maplibregl.Map };
      if (win.__v2map === map) delete win.__v2map;
      map.remove();
    };
  }, []);

  const zoomBy = useCallback((factor: number) => {
    mapRef.current?.zoomTo(mapRef.current.getZoom() + factor, { duration: 220 });
  }, []);

  return (
    <div className="v2map" data-v2="map-prototype">
      <header className="v2map__head">
        <div className="v2map__hazard" aria-hidden="true" />
        <div className="v2map__bar">
          <span className="v2map__service">PULS-MSK · MAP PREVIEW · 28.11.2026</span>
          <span className="v2map__code">MAP-08</span>
        </div>
      </header>

      <main className="v2map__stage" aria-label="Карта Москвы — прототип v2">
        <div ref={containerRef} className="v2map__canvas" data-v2-map="1" />

        <div className="v2map__zoom">
          <button
            type="button"
            className="v2map__zoom-btn"
            onClick={() => zoomBy(1)}
            aria-label="Приблизить"
          >
            +
          </button>
          <button
            type="button"
            className="v2map__zoom-btn"
            onClick={() => zoomBy(-1)}
            aria-label="Отдалить"
          >
            &minus;
          </button>
        </div>

        {error && (
          <p className="v2map__error" role="alert">
            {error}
          </p>
        )}
      </main>

      <footer className="v2map__legend">
        <ul className="v2map__keys" aria-label="Условные обозначения">
          {LEGEND.map((item) => (
            <li className="v2map__key" key={item.key}>
              <span
                className="v2map__swatch"
                data-kind={item.kind}
                data-key={item.key}
                aria-hidden="true"
              />
              <span className="v2map__key-name">{item.label}</span>
              <span className="v2map__key-hex">{item.hex}</span>
            </li>
          ))}
        </ul>
        <p className="v2map__source">
          © OPENSTREETMAP · ODbL · ЛОКАЛЬНЫЕ ТАЙЛЫ · НЕ ПРОДУКТ
        </p>
      </footer>
    </div>
  );
}
