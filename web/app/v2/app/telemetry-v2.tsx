"use client";

// ── Блок 3 · /v2/app · ОСТРОВ 1: БРЕНД-ПЛАШКА И ТЕЛЕМЕТРИЯ ─────────────────
//
// Схема верха утверждена владельцем по кадрам `shots/brand-row2`:
//   · свёрнуто — одна ink-плашка «ПУЛЬС МОСКВЫ» 290×44 (кнопка) и поиск 44×44;
//   · по тапу плашка раскрывает панель 184 px поверх карты: температура
//     36 px USSR Stencil + компактный 2D/3D, «ВЕТЕР / 0,8 М/С», три иконки
//     осадков и дата/время среза двумя колонками.
// Числа работ и слова «темп.», «работ», «срез» из телеметрии убраны: число
// работ живёт в острове слоёв, погода — в иконках осадков.
//
// Данные — те же сторы, что у слоёв (`island-data-v2`). Активная иконка осадков
// выбирается по коду WMO (`skyState`), то есть панель показывает то же
// состояние неба, что рисует карта; под `?sky=rain|snow|fog` берётся режим
// кадра — иначе кадр приёмки зависел бы от живой погоды за окном.
//
// Поведение: закрытие по pointerdown вне плашки и панели (как у поля поиска
// в search-v2.tsx) и по Escape; фокус возвращается на плашку. Панель — оверлей
// над картой, вне её рамки карта не блокируется.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { skyState } from "../../atmosphere/sky";
import { weatherStore } from "../../layers/weather-store";
import type { WeatherValues } from "../../live-weather";
import { V2PrecipGlyph, type PrecipIconKey } from "../icons";
import { signedTemp, useFacts, useWeatherSnapshot } from "./island-data-v2";
import PerfHudV2 from "./perf-hud-v2";
import SceneToggleV2 from "./scene-toggle-v2";
import type { SkyMode } from "./sky-v2";

const PANEL_ID = "v2-telemetry-panel";

const PRECIP: { key: PrecipIconKey; label: string }[] = [
  { key: "drop", label: "дождь" },
  { key: "snow", label: "снег" },
  { key: "fog", label: "туман" },
];

/**
 * Мокрый снег и ледяная крупа (WMO 68, 69, 79) — та же снежинка: `skyState`
 * знает только чистые «дождь/снег/туман», а в панели это осадки одного вида.
 */
const SLEET_CODES = new Set([68, 69, 79]);

/** Активная иконка осадков: режим кадра главнее данных, данные — главнее пустоты. */
function precipIcon(values: WeatherValues | null, sky: SkyMode): PrecipIconKey | null {
  const forced = sky !== "off" && sky !== "auto" ? sky : null;
  if (!forced && values && values.weatherCode !== null && SLEET_CODES.has(values.weatherCode)) {
    return "snow";
  }
  const state = forced ?? skyState(values);
  if (state === "rain") return "drop";
  if (state === "snow") return "snow";
  if (state === "fog") return "fog";
  return null;
}

/** «27.11 09:14» из meta.json → две колонки «27.11» и «09:14». */
function stampParts(clock: string | null): { date: string; time: string } {
  if (!clock) return { date: "—", time: "—" };
  const [date, time] = clock.trim().split(/\s+/);
  return { date: date ?? "—", time: time ?? "—" };
}

export default function TelemetryV2({
  minutes,
  sky,
  perf,
  children,
}: {
  minutes: number | null;
  /** Режим кадра `?sky=` — тот же, что у погодного оверлея. */
  sky: SkyMode;
  /** `?perf=1`: в острове живёт HUD замера, схема плашки не показывается. */
  perf: boolean;
  /** Легенда (только десктоп) — внутри того же острова. */
  children?: ReactNode;
}) {
  const snapshot = useWeatherSnapshot();
  const facts = useFacts();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLElement | null>(null);
  const plateRef = useRef<HTMLButtonElement | null>(null);

  const values = snapshot ? (weatherStore.at(minutes) ?? snapshot) : null;
  const active = precipIcon(values, sky);
  const wind = values ? `${values.windSpeedMs.toFixed(1).replace(".", ",")} м/с` : "—";
  const stamp = stampParts(facts.clock);

  /** Закрыть и вернуть фокус на плашку — после тапа мимо и после Escape. */
  const close = () => {
    setOpen(false);
    // Фокус ставим следующим кадром: тап мимо сначала сбрасывает его на body.
    window.requestAnimationFrame(() => plateRef.current?.focus());
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      close();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
    // close — стабильная ссылка по смыслу: setOpen и ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <section
      ref={rootRef}
      className="v2app-island v2app-island--tl"
      data-v2-telemetry="1"
      data-v2-perf={perf ? "1" : undefined}
      data-expanded={open ? "1" : undefined}
      aria-label="Телеметрия города"
    >
      {perf ? (
        // P3.6d: под ?perf=1 место в шапке важнее плашки — HUD с числами.
        <header className="v2app-bar" data-v2-bar="1">
          <span className="v2app-brand">ПУЛЬС</span>
          <PerfHudV2 />
        </header>
      ) : (
        <>
          <button
            ref={plateRef}
            type="button"
            className="v2app-telemetry__plate"
            data-v2-brand-plate="1"
            aria-expanded={open}
            aria-controls={PANEL_ID}
            aria-label="Пульс Москвы — погода и режим сцены"
            title="Погода и режим сцены"
            onClick={() => (open ? close() : setOpen(true))}
          >
            <span className="v2app-brand">ПУЛЬС МОСКВЫ</span>
            <span className="v2app-telemetry__marker" aria-hidden="true">
              ▾
            </span>
          </button>

          <div
            className="v2app-telemetry__panel"
            id={PANEL_ID}
            data-v2-telemetry-panel="1"
            data-open={open ? "1" : "0"}
            hidden={!open}
            aria-label="Погода и режим сцены"
          >
            <div className="v2app-telemetry__head">
              <span className="stencil v2app-telemetry__temp" data-v2-temp="1">
                {values ? signedTemp(values.temperatureC) : "—"}
              </span>
              <SceneToggleV2 />
            </div>

            <div className="v2app-telemetry__rows">
              <div className="v2app-telemetry__row" data-v2-row="wind">
                <span className="v2app-telemetry__key">ВЕТЕР</span>
                <span className="v2app-telemetry__val" data-v2-wind="1">
                  {wind}
                </span>
              </div>

              <div className="v2app-telemetry__row v2app-telemetry__row--precip" data-v2-row="precip">
                {PRECIP.map((item) => {
                  const on = active === item.key;
                  return (
                    <span
                      key={item.key}
                      className="v2app-telemetry__badge"
                      data-v2-precip={item.key}
                      data-on={on ? "1" : "0"}
                      role={on ? "img" : undefined}
                      aria-label={on ? `Осадки: ${item.label}` : undefined}
                      aria-hidden={on ? undefined : "true"}
                      title={item.label}
                    >
                      <V2PrecipGlyph name={item.key} />
                    </span>
                  );
                })}
              </div>

              <div className="v2app-telemetry__row" data-v2-row="stamp">
                <span className="v2app-telemetry__key" data-v2-stamp-date="1">
                  {stamp.date}
                </span>
                <span className="v2app-telemetry__val" data-v2-stamp-time="1">
                  {stamp.time}
                </span>
              </div>
            </div>
          </div>
        </>
      )}

      {children}
    </section>
  );
}
