"use client";

/**
 * /v2/probe3d/city/ — проба Фазы 2.
 *
 * Вопрос: держится ли кадр r01 на телефоне — земля/вода/зелень из
 * basemap.pmtiles, плита с hazard-торцами, тени домов на плиту, pinch-зум,
 * окна по фактическому размеру в пикселях.
 *
 * Вся сцена в ./city.ts; здесь монтирование canvas, HUD ?debug=1 и статус.
 * Страница публикует window.__probe3dCity (ready/measure/setView/waitForStream).
 */

import { useEffect, useRef, useState } from "react";
import type { CityStats } from "./city";
import "./city.css";

const fmt = (n: number): string => n.toLocaleString("ru-RU");

const lodLabel = (stats: CityStats): string => {
  if (stats.windowMix > 0.5) return "БЛИЖНИЙ · ОКНА";
  if (stats.heightMix > 0.98) return "СРЕДНИЙ · ОБЪЁМ";
  if (stats.heightMix > 0.02) return "ПЕРЕХОД · 2D→3D";
  return "ДАЛЬНИЙ · 2D-ПЛАН";
};

export default function ProbeCityPage() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState("открываю данные…");
  const [stats, setStats] = useState<CityStats | null>(null);
  const [debug, setDebug] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | null = null;
    const debugMode = new URLSearchParams(window.location.search).get("debug") === "1";
    setDebug(debugMode);

    window.__probe3dCity = { ready: false };

    void (async () => {
      try {
        const { createCityScene } = await import("./city");
        if (cancelled || !hostRef.current || !canvasRef.current) return;
        const handle = await createCityScene(canvasRef.current, hostRef.current, {
          onStatus: setStatus,
          onStats: debugMode ? setStats : undefined,
        });
        if (cancelled) {
          handle.dispose();
          return;
        }
        dispose = handle.dispose;
        setStatus("");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        window.__probe3dCity = { ready: false, error: message };
        setStatus(`ошибка: ${message}`);
      }
    })();

    return () => {
      cancelled = true;
      dispose?.();
    };
  }, []);

  return (
    <main className="city" ref={hostRef}>
      <canvas className="city__canvas" ref={canvasRef} />
      {debug && stats ? (
        <div className="city__debug" aria-hidden="true">
          <div className="city__debug-line">
            <b>{stats.fps}</b> fps · кадр {stats.frameMs} / p95 {stats.frameP95} мс · render {stats.renderMs} мс
          </div>
          <div className="city__debug-line">
            вызовы <b>{stats.calls}</b> · треуг {fmt(stats.triangles)} · тайлы {stats.tiles}
            {stats.tilesLoading > 0 ? ` (+${stats.tilesLoading})` : ""} · дома <b>{fmt(stats.buildings)}</b>
          </div>
          <div className="city__debug-line">
            геометрий {stats.geometries} · текстур {stats.textures} · буфер {stats.bufferMB} МБ · heap{" "}
            {stats.heapMB} МБ
          </div>
          <div className="city__debug-line">
            {lodLabel(stats)} · H {stats.heightM} м · высота {stats.heightMix} · окна {stats.windowMix} · z
            {stats.tileZoom} · кадр {fmt(stats.spanM)} м
          </div>
          <div className="city__debug-line">
            окна {stats.windowPx} px → {stats.windowPxEff} px (×{stats.windowStretch}){" "}
            {stats.windowsOn ? "вкл" : "выкл (плоский тон)"} · тени{" "}
            {stats.shadowsOn ? `вкл ${stats.shadowMap}` : "выкл"} · зелень {stats.greenPolys} · вода{" "}
            {stats.waterPolys}
          </div>
          <div className="city__debug-line">
            дороги {stats.roads} · {stats.roadMB} МБ · плита {stats.plateM} м = {stats.platePx} px ·
            hazard {stats.hazardPx} px · выносок {stats.labelsVisible}/{stats.labels}
          </div>
        </div>
      ) : null}
      {status ? <p className="city__status">{status}</p> : null}
    </main>
  );
}
