"use client";

// ── Блок 3 · /v2/app · ПЕРЕКЛЮЧАТЕЛЬ 2D / 3D (компактный, в панели) ────────
//
// Режим — параметр `?scene=`: `3d` (по умолчанию) или `2d`. Движок карты и
// сцена Three.js монтируются один раз при старте, поэтому переключение —
// перезагрузка с новым параметром; `?building`, `?t`, `?work` сохраняются.
//
// С переездом в телеметрию (схема владельца, кадры shots/brand-row2) трек стал
// компактным: контейнер 72×44 — тач-зона по высоте, сам трек 72×34, ячейка
// 33×28 с подписью 12 px. Кнопка выше ячейки на всю высоту 44, поэтому активная
// заливка рисуется подложкой ::before, а не фоном кнопки.

import { useEffect, useState } from "react";
import { readSceneParam, type V2SceneMode } from "./session";

const MODES: { mode: V2SceneMode; label: string; param: string }[] = [
  { mode: "map", label: "2D", param: "2d" },
  { mode: "3d", label: "3D", param: "3d" },
];

export default function SceneToggleV2() {
  // Корень и продукт открываются в 3D по умолчанию; до чтения `?scene=` в
  // эффекте подсвечена кнопка 3D, чтобы не мигать 2D при 3D-сцене.
  const [current, setCurrent] = useState<V2SceneMode>("3d");

  useEffect(() => {
    setCurrent(readSceneParam(window.location.search));
  }, []);

  const switchTo = (mode: V2SceneMode, param: string) => {
    if (mode === current) return;
    const url = new URL(window.location.href);
    url.searchParams.set("scene", param);
    window.location.assign(url.toString());
  };

  return (
    <div className="v2app-scene" data-v2-scene-wrap="1">
      <div
        className="v2app-scene__track"
        role="group"
        aria-label="Режим сцены"
        data-v2-scene-toggle="1"
      >
        {MODES.map((item) => (
          <button
            key={item.mode}
            type="button"
            className="v2app-scene__btn"
            data-v2-scene={item.param}
            aria-pressed={current === item.mode}
            onClick={() => switchTo(item.mode, item.param)}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}
