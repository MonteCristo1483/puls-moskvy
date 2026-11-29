"use client";

/**
 * /v2/probe3d/ — страница-ворота Фазы 0.
 *
 * Вопрос, на который она отвечает: можно ли на Three.js из НАШИХ данных
 * (buildings.pmtiles, 35 реальных домов квартала Краснопрудной) получить вид
 * design/refs3d/r01.jpg — бумажный макет с изометрией, окнами на фасадах,
 * цветными объёмами, землёй на плите, чёрным контуром и тёмной плитой.
 * Если вид не ловится — дальше проект в эту сторону не идёт.
 *
 * Вся сцена в ./scene.ts; здесь только монтирование canvas и статус загрузки.
 * Для замеров страница публикует window.__probe3d (ready/measure/resize).
 */

import { useEffect, useRef, useState } from "react";
import "./probe3d.css";

export default function Probe3DPage() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState("загружаю данные…");

  useEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | null = null;

    window.__probe3d = { ready: false };

    void (async () => {
      try {
        const { createProbe } = await import("./scene");
        if (cancelled || !hostRef.current || !canvasRef.current) return;
        const handle = await createProbe(canvasRef.current, hostRef.current, { onStatus: setStatus });
        if (cancelled) {
          handle.dispose();
          return;
        }
        dispose = handle.dispose;
        setStatus("");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        window.__probe3d = { ready: false, error: message };
        setStatus(`ошибка: ${message}`);
      }
    })();

    return () => {
      cancelled = true;
      dispose?.();
    };
  }, []);

  return (
    <main className="probe3d" ref={hostRef}>
      <canvas className="probe3d__canvas" ref={canvasRef} />
      <div className="probe3d__hud" aria-hidden="true">
        <span>PROBE 3D · МАТРОССКАЯ ТИШИНА · СОКОЛЬНИКИ</span>
        <span>buildings.pmtiles · ortho 35.264° / 45° · квартал 348 м</span>
      </div>
      {status ? <p className="probe3d__status">{status}</p> : null}
    </main>
  );
}
