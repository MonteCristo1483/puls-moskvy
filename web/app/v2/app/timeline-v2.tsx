"use client";

// ── P3.1b · /v2/app · ТАЙМЛАЙН ─────────────────────────────────────────────
//
// Полоса 64 px: шкала на сутки, деление каждый час (24 деления), подписи
// каждые 3 часа кеглем 12 px, метка выбранного часа — кислотой, тач-строка
// 44 px. Поведение — как v1 `app/timeline.tsx`: выбор живёт в `?t=HH:MM`,
// клик и перетаскивание по шкале, клавиши (←/→ — час, PageUp/PageDown — три,
// Home/End — края). «Сейчас» стоит в доке и убирает параметр.

import { useMemo, useRef } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { formatClock, MINUTES_PER_DAY } from "./session";

const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
/** Последний выбираемый час: «сегодня 23:00» — граница суток. */
const LAST_HOUR_MINUTES = (HOURS_PER_DAY - 1) * MINUTES_PER_HOUR;
/** Подписи каждые 3 часа — 8 штук по 12 px. */
const LABELED_HOURS = [0, 3, 6, 9, 12, 15, 18, 21];

function percent(minutes: number): number {
  return (
    (Math.min(MINUTES_PER_DAY, Math.max(0, minutes)) / MINUTES_PER_DAY) * 100
  );
}

function clampSelection(minutes: number): number {
  if (!Number.isFinite(minutes)) return 0;
  if (minutes < 0) return 0;
  if (minutes > LAST_HOUR_MINUTES) return LAST_HOUR_MINUTES;
  return Math.round(minutes / MINUTES_PER_HOUR) * MINUTES_PER_HOUR;
}

export default function TimelineV2({
  minutes,
  nowMinutes,
  onChange,
}: {
  /** Выбранные минуты от полуночи или null — живой режим. */
  minutes: number | null;
  /** Текущие московские минуты; null до монтирования. */
  nowMinutes: number | null;
  onChange: (next: number | null) => void;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const live = minutes === null;
  // SSR и первый кадр — без «сейчас» (его ещё нет): метка на полуночи.
  // После монтирования живой режим ставит её на текущее время.
  const currentMinutes = minutes ?? nowMinutes ?? 0;
  const selectedHour = Math.floor(currentMinutes / MINUTES_PER_HOUR);

  const ticks = useMemo(
    () => Array.from({ length: HOURS_PER_DAY }, (_, hour) => hour),
    [],
  );

  const applyClientX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    const clamped = Math.min(1, Math.max(0, ratio));
    const hour = Math.min(
      HOURS_PER_DAY - 1,
      Math.max(0, Math.round(clamped * HOURS_PER_DAY)),
    );
    onChange(hour * MINUTES_PER_HOUR);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const track = event.currentTarget;
    track.focus();
    draggingRef.current = true;
    try {
      track.setPointerCapture(event.pointerId);
    } catch {
      // Захват не критичен: клик всё равно обработан ниже.
    }
    applyClientX(event.clientX);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    applyClientX(event.clientX);
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Указатель уже отпущен — отпускать нечего.
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const base = clampSelection(
      minutes ?? Math.floor(currentMinutes / MINUTES_PER_HOUR) * MINUTES_PER_HOUR,
    );
    let next: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp":
        next = base + MINUTES_PER_HOUR;
        break;
      case "ArrowLeft":
      case "ArrowDown":
        next = base - MINUTES_PER_HOUR;
        break;
      case "PageUp":
        next = base + 3 * MINUTES_PER_HOUR;
        break;
      case "PageDown":
        next = base - 3 * MINUTES_PER_HOUR;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = LAST_HOUR_MINUTES;
        break;
      default:
        return;
    }
    event.preventDefault();
    onChange(clampSelection(next));
  };

  const left = percent(currentMinutes);
  // Подпись часа у краёв шкалы не выезжает за полосу: на 23:42 «23:42» иначе
  // обрезалось бы правым краем.
  const readoutLeft = Math.min(93, Math.max(7, left));

  return (
    <div
      className="v2app-timeline"
      data-v2-timeline="1"
      data-v2-timeline-mode={live ? "live" : "fixed"}
      data-v2-timeline-value={formatClock(currentMinutes)}
      title="Время на карте: погода, ветер и тени считаются на выбранный час. Ссылка сохраняет выбор (?t=ЧЧ:ММ)."
    >
      <div
        ref={trackRef}
        className="v2app-timeline__slider"
        role="slider"
        tabIndex={0}
        aria-label="Время суток, Москва"
        aria-valuemin={0}
        aria-valuemax={MINUTES_PER_DAY - 1}
        aria-valuenow={currentMinutes}
        aria-valuetext={formatClock(currentMinutes)}
        data-v2-timeline-slider="1"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
      >
        <span
          className="v2app-timeline__readout"
          data-v2-readout="1"
          style={{ left: `${readoutLeft}%` }}
        >
          {formatClock(currentMinutes)}
        </span>

        <div className="v2app-timeline__track">
          {ticks.map((hour) => (
            <span
              key={hour}
              className="v2app-timeline__tick"
              data-v2-tick="1"
              data-major={hour % 3 === 0 ? "1" : "0"}
              aria-hidden="true"
              style={{ left: `${percent(hour * MINUTES_PER_HOUR)}%` }}
            />
          ))}
          <span
            className="v2app-timeline__thumb"
            data-v2-thumb="1"
            aria-hidden="true"
            style={{ left: `${left}%` }}
          />
        </div>
      </div>

      <div className="v2app-timeline__labels" aria-hidden="true">
        {LABELED_HOURS.map((hour) => (
          <span
            key={hour}
            className="v2app-timeline__label"
            data-v2-label="1"
            style={{ left: `${percent(hour * MINUTES_PER_HOUR)}%` }}
          >
            {hour < 10 ? `0${hour}` : String(hour)}
          </span>
        ))}
        <span
          className="v2app-timeline__label v2app-timeline__label--last"
          data-v2-end-label="1"
          style={{ left: "100%" }}
        >
          24
        </span>
      </div>

      <span className="v2app-sr">
        Выбран {formatClock(currentMinutes)}, час {selectedHour}
      </span>
    </div>
  );
}
