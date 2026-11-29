"use client";

// ── P3.5 · /v2/app · ПЛИТА-ОСНОВАНИЕ (тёмный торец из r16) ──────────────────
//
// Варианты кадра за URL-флагом `?plate=off|edge|plate`:
//   · off   — по умолчанию: слой НЕ рендерится, в DOM 0 элементов, продукт
//             не меняется ни на пиксель;
//   · edge  — нижняя грань: полоса 12 px по низу области карты (над
//             таймлайном), фон #0B0B0C, по ней hazard-полосы 45° (штрих
//             #F2671B, жёсткие 0-стопы, период 10 px — без градиента), по
//             краям — уголковые кронштейны 12×12 из линий 1 px #F5F5F2;
//   · plate — та же грань снизу + полосы 12 px по верхней, левой и правой
//             кромке (только чёрный #0B0B0C, без hazard), внутренняя бумажная
//             лип-линия 1 px #F5F5F2 и кронштейны в 4 углах.
//
// Всё это — ТОЛЬКО DOM: ни одного нового GL-слоя, ни одного тайла и ни одной
// правки движка. Плита — оверлей поверх карты: канвас не меняет ни размера, ни
// позиции (в отличие от листа, у плиты нет ресайза). Слой целиком прозрачен для
// указателя (`pointer-events: none`): карту можно тянуть, а `elementFromPoint`
// в центре полосы по-прежнему отдаёт canvas карты.
//
// Порядок слоёв ровно как в задании: бумага листа снаружи (z 6), плита внутри
// (z 5), карта под ними. Поэтому в `?sheet=full` плита встаёт внутрь засечек
// линейки (18 px = поле 12 + засечка 6) и линейки/подписи не закрывает.
//
// Зазор до контролов: полоса стоит в 4 px от нижней кромки сцены (до ползунка
// таймлайна — следующие 4 px), а поиск/легенда в режимах плиты отодвинуты от
// кромки на её толщину. Размеры тач-целей (44) при этом не меняются.

import { useEffect, useState } from "react";

export type PlateMode = "off" | "edge" | "plate";

/** Толщина полосы плиты (все кромки). */
export const PLATE_BAND_PX = 12;
/** Кронштейн: квадрат 12×12 из плеч 1 px. */
export const PLATE_BRACKET_PX = 12;
/** Плечо кронштейна. */
export const PLATE_ARM_PX = 1;
/** Период hazard-штриха: 5 px сигнального + 5 px чёрного. */
export const PLATE_HAZARD_PERIOD_PX = 10;
/** Зазор от полосы до нижней кромки сцены (и до ползунка таймлайна). */
export const PLATE_GUTTER_PX = 4;
/** В `?sheet=full` плита — внутрь поля 12 и засечек 6 px. */
export const PLATE_SHEET_INSET_PX = 18;

const BOTTOM_CORNERS = ["bl", "br"] as const;
const ALL_CORNERS = ["tl", "tr", "bl", "br"] as const;

/** `?plate=off|edge|plate`; пустое/чужое значение — `off` (продукт прежний). */
export function readPlateParam(search: string): PlateMode {
  const raw = new URLSearchParams(search).get("plate");
  return raw === "edge" || raw === "plate" ? raw : "off";
}

/**
 * Режим плиты из URL. Сервер и первый клиентский кадр — всегда `off`
 * (в SSR `window` нет, а состояние до гидратации должно совпадать): слой
 * появляется только после монтирования, поэтому дефолтный продукт остаётся
 * байт-в-байт прежним и в HTML, и в первом кадре.
 */
export function usePlateMode(): PlateMode {
  const [mode, setMode] = useState<PlateMode>("off");
  useEffect(() => {
    setMode(readPlateParam(window.location.search));
  }, []);
  return mode;
}

/** Уголок: два плеча по 1 px, сходятся на внешней кромке плиты. */
function Bracket({ corner }: { corner: (typeof ALL_CORNERS)[number] }) {
  return (
    <span
      className={`v2app-plate__bracket v2app-plate__bracket--${corner}`}
      data-v2-plate-bracket={corner}
    >
      <span
        className="v2app-plate__arm v2app-plate__arm--h"
        data-v2-plate-arm="h"
      />
      <span
        className="v2app-plate__arm v2app-plate__arm--v"
        data-v2-plate-arm="v"
      />
    </span>
  );
}

export default function PlateOverlay({ mode }: { mode: PlateMode }) {
  if (mode === "off") return null;

  const corners = mode === "plate" ? ALL_CORNERS : BOTTOM_CORNERS;

  return (
    <div
      className={`v2app-plate v2app-plate--${mode}`}
      data-v2-plate-layer={mode}
      data-v2-plate-band={PLATE_BAND_PX}
      aria-hidden="true"
    >
      {/* Бумажная подложка под плитой: 4 px до таймлайна (только без листа). */}
      <span className="v2app-plate__mat" data-v2-plate-mat="1" />

      {mode === "plate" && (
        <>
          <span
            className="v2app-plate__side v2app-plate__side--top"
            data-v2-plate-edge="top"
          />
          <span
            className="v2app-plate__side v2app-plate__side--left"
            data-v2-plate-edge="left"
          />
          <span
            className="v2app-plate__side v2app-plate__side--right"
            data-v2-plate-edge="right"
          />
        </>
      )}

      <span
        className="v2app-plate__edge"
        data-v2-plate-edge="bottom"
        data-v2-plate-hazard="1"
      />

      {mode === "plate" && (
        <span className="v2app-plate__lip" data-v2-plate-lip="1" />
      )}

      {corners.map((corner) => (
        <Bracket key={corner} corner={corner} />
      ))}
    </div>
  );
}
