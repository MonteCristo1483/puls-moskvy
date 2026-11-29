"use client";

// ── P3.4 · /v2/app · БУМАЖНЫЙ ЛИСТ, РАМКА, КРОП-МАРКИ И ЛИНЕЙКИ ─────────────
//
// Варианты кадра за URL-флагом `?sheet=off|marks|full`:
//   · off   — по умолчанию: слой НЕ рендерится, в DOM 0 элементов, продукт
//             не меняется ни на пиксель;
//   · marks — минимум: 4 кроп-марки по углам области карты (внутренний отступ
//             12 px, плечо 20 px, толщина 1 px, цвет #0B0B0C), больше ничего;
//   · full  — лист: поле 12 px бумаги #F5F5F2 по краям карты, рамка 1 px
//             #2E2E30, кроп-марки в поле, линейки по верхней и левой кромке
//             (штрих 1 px каждые 48 px, подписи 12 px #0B0B0C каждые 3 штриха),
//             метки «A»/«B» на бумажных плашках в двух углах и плашка
//             «1:12 500 · Z 14,4» внизу слева над доком.
//
// Всё это — ТОЛЬКО DOM: ни одного нового GL-слоя, ни одного нового тайла и ни
// одной правки движка. Слой лежит над канвасом и целиком прозрачен для
// указателя (`pointer-events: none`): карту можно тянуть, а `elementFromPoint`
// в центре кадра по-прежнему отдаёт canvas карты. Плашки — не кнопки, поэтому
// им `pointer-events: auto` не выдаётся: перехватывать клики нечему.
//
// В `full` поле съедает у карты 12 px с каждой стороны: канвас — тот же
// absolute-блок, но с `inset: 12px` (CSS ниже, по `data-sheet-mode` на сцене).
// MapLibre следит за размером контейнера своим ResizeObserver и перерисовывает
// кадр — ресайз без обрезки и без прокрутки.
//
// Числа на линейках — координаты листа в px (000, 048, …), подпись ставится на
// каждый третий штрих: без отдельной легенды понятно, что за шкала.

import { useEffect, useRef, useState } from "react";

export type SheetMode = "off" | "marks" | "full";

/** Поле листа в `full`: канвас ужимается на эти px с каждой стороны. */
export const SHEET_FIELD_PX = 12;
/** Шаг штриха линейки. */
export const SHEET_TICK_STEP_PX = 48;
/** Подпись — на каждый третий штрих. */
export const SHEET_TICK_LABEL_EVERY = 3;
/** Плечо кроп-марки. */
export const SHEET_CROP_ARM_PX = 20;

const CORNERS = ["tl", "tr", "bl", "br"] as const;

/** `?sheet=off|marks|full`; пустое/чужое значение — `off` (продукт прежний). */
export function readSheetParam(search: string): SheetMode {
  const raw = new URLSearchParams(search).get("sheet");
  return raw === "marks" || raw === "full" ? raw : "off";
}

/**
 * Режим листа из URL. Сервер и первый клиентский кадр — всегда `off`
 * (в SSR `window` нет, а состояние до гидратации должно совпадать): слой
 * появляется только после монтирования, поэтому дефолтный продукт остаётся
 * байт-в-байт прежним и в HTML, и в первом кадре.
 */
export function useSheetMode(): SheetMode {
  const [mode, setMode] = useState<SheetMode>("off");
  useEffect(() => {
    setMode(readSheetParam(window.location.search));
  }, []);
  return mode;
}

/** Индексы штрихов: 0, 1, … пока штрих не убежал за длину кромки. */
function tickIndexes(length: number): number[] {
  const last = Math.max(0, Math.floor(length / SHEET_TICK_STEP_PX));
  return Array.from({ length: last + 1 }, (_, index) => index);
}

function label(px: number): string {
  return String(px).padStart(3, "0");
}

function CropMarks() {
  return (
    <>
      {CORNERS.map((corner) => (
        <span
          key={corner}
          className={`v2app-paper__crop v2app-paper__crop--${corner}`}
          data-v2-crop={corner}
        >
          <span
            className="v2app-paper__arm v2app-paper__arm--h"
            data-v2-crop-arm="h"
          />
          <span
            className="v2app-paper__arm v2app-paper__arm--v"
            data-v2-crop-arm="v"
          />
        </span>
      ))}
    </>
  );
}

export default function SheetOverlay({ mode }: { mode: SheetMode }) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });

  // Линейки считаются от НАСТОЯЩЕГО размера сцены: 390 и 1440 получают
  // каждый своё число штрихов, без магических констант.
  useEffect(() => {
    if (mode === "off") return;
    const element = rootRef.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      setBox((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [mode]);

  if (mode === "off") return null;

  const mapWidth = Math.max(0, box.width - SHEET_FIELD_PX * 2);
  const mapHeight = Math.max(0, box.height - SHEET_FIELD_PX * 2);
  const acrossTicks = tickIndexes(mapWidth);
  const downTicks = tickIndexes(mapHeight);

  return (
    <div
      ref={rootRef}
      className={`v2app-paper v2app-paper--${mode}`}
      data-v2-sheet-layer={mode}
      data-v2-sheet-field={mode === "full" ? SHEET_FIELD_PX : undefined}
      aria-hidden="true"
    >
      {mode === "marks" ? (
        <CropMarks />
      ) : (
        <>
          <div className="v2app-paper__frame" data-v2-sheet-frame="1" />
          <CropMarks />

          <div
            className="v2app-paper__ruler v2app-paper__ruler--top"
            data-v2-sheet-ruler="top"
          >
            {acrossTicks.map((index) => (
              <span
                key={`tick-${index}`}
                className="v2app-paper__tick"
                data-v2-sheet-tick="top"
                style={{ left: index * SHEET_TICK_STEP_PX }}
              />
            ))}
            {acrossTicks
              .filter((index) => index % SHEET_TICK_LABEL_EVERY === 0)
              .map((index) => (
                <span
                  key={`label-${index}`}
                  className="v2app-paper__tick-label"
                  data-v2-sheet-tick-label="top"
                  style={{ left: index * SHEET_TICK_STEP_PX + 3 }}
                >
                  {label(index * SHEET_TICK_STEP_PX)}
                </span>
              ))}
          </div>

          <div
            className="v2app-paper__ruler v2app-paper__ruler--left"
            data-v2-sheet-ruler="left"
          >
            {downTicks.map((index) => (
              <span
                key={`tick-${index}`}
                className="v2app-paper__tick"
                data-v2-sheet-tick="left"
                style={{ top: index * SHEET_TICK_STEP_PX }}
              />
            ))}
            {downTicks
              .filter((index) => index % SHEET_TICK_LABEL_EVERY === 0)
              .map((index) => (
                <span
                  key={`label-${index}`}
                  className="v2app-paper__tick-label v2app-paper__tick-label--v"
                  data-v2-sheet-tick-label="left"
                  style={{ top: index * SHEET_TICK_STEP_PX + 2 }}
                >
                  {label(index * SHEET_TICK_STEP_PX)}
                </span>
              ))}
          </div>

          <span className="v2app-paper__tag v2app-paper__tag--a" data-v2-sheet-tag="A">
            A
          </span>
          <span className="v2app-paper__tag v2app-paper__tag--b" data-v2-sheet-tag="B">
            B
          </span>

          <span className="v2app-paper__scale" data-v2-sheet-scale="1">
            1:12 500 · Z 14,4
          </span>
        </>
      )}
    </div>
  );
}
