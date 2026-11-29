"use client";

/**
 * /v2/probe3d/city/ — проба Фазы 2b.
 *
 * Страница — только оболочка: канвас, выноски и HUD монтирует общий модуль
 * `web/app/v3d/scene3d.ts` (тот же, что стоит в продукте под `?scene=3d`).
 * Здесь остались статус загрузки и публикация `window.__probe3dCity` для
 * скриптов кадров/замеров (`scripts/probe3d-city-phase2b-shot.mjs`).
 *
 * Совместимость со скриптами: `setView({ cx, cz, height })` — обёртка над
 * контрактом модуля `setView([x, z], heightM)`.
 */

import { useEffect, useRef, useState } from "react";
import type { Scene3dHandle } from "../../../v3d/scene3d";
import "./city.css";

type ProbeSetView = (next: { cx?: number; cz?: number; height?: number }) => void;
type ProbeGlobal = Omit<Partial<Scene3dHandle>, "setView"> & {
  ready: boolean;
  error?: string;
  setView: ProbeSetView;
};

declare global {
  interface Window {
    __probe3dCity?: ProbeGlobal;
  }
}

export default function ProbeCityPage() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState("открываю данные…");

  useEffect(() => {
    let cancelled = false;
    let handle: Scene3dHandle | null = null;
    const debugMode = new URLSearchParams(window.location.search).get("debug") === "1";

    window.__probe3dCity = { ready: false, setView: () => {} };

    void (async () => {
      try {
        const { mountScene3d } = await import("../../../v3d/scene3d");
        if (cancelled || !hostRef.current) return;
        const mounted = await mountScene3d(hostRef.current, {
          debug: debugMode,
          labels: true,
          onStatus: setStatus,
        });
        if (cancelled) {
          mounted.destroy();
          return;
        }
        handle = mounted;
        const setView: ProbeSetView = (next) => {
          const current = mounted.currentView();
          mounted.setView(
            [next.cx ?? current.cx, next.cz ?? current.cz],
            next.height ?? null,
          );
        };
        window.__probe3dCity = { ...mounted, ready: true, setView };
        setStatus("");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        window.__probe3dCity = { ready: false, error: message, setView: () => {} };
        setStatus(`ошибка: ${message}`);
      }
    })();

    return () => {
      cancelled = true;
      handle?.destroy();
      delete window.__probe3dCity;
    };
  }, []);

  return (
    <main className="city" ref={hostRef}>
      {status ? <p className="city__status">{status}</p> : null}
    </main>
  );
}
