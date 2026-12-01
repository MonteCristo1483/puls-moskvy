"use client";

// ── Блок 3 · /v2/app · ОСТРОВ 1: ТЕЛЕМЕТРИЯ ───────────────────────────────
//
// Крупные цифры шрифтом USSR Stencil: температура и число работ. Под ними
// Martian Mono 12 px: ветер, осадки и дата среза. Температура и осадки
// берутся на выбранный час таймлайна (`weatherStore.at`), иначе — текущие.

import { weatherStore } from "../../layers/weather-store";
import {
  signedTemp,
  useFacts,
  useWeatherSnapshot,
  useWorksState,
  WORKS_FALLBACK_COUNT,
} from "./island-data-v2";

export default function TelemetryV2({ minutes }: { minutes: number | null }) {
  const snapshot = useWeatherSnapshot();
  const works = useWorksState();
  const facts = useFacts();

  const values = snapshot ? (weatherStore.at(minutes) ?? snapshot) : null;
  const count = works.data ? works.data.objects : WORKS_FALLBACK_COUNT;
  const wind = values ? `ветер ${values.windSpeedMs.toFixed(1)} м/с` : "ветер —";
  const precip =
    values && values.precipitationMm > 0
      ? `дождь ${values.precipitationMm.toFixed(1)} мм`
      : "без осадков";
  const stamp = facts.clock
    ? `срез ${facts.clock}`
    : facts.status === "loading"
      ? "срез · загрузка"
      : "срез · нет данных";

  return (
    <div className="v2app-telemetry">
      <div className="v2app-telemetry__row">
        <div className="v2app-telemetry__cell">
          <span className="stencil v2app-telemetry__num" data-v2-temp="1">
            {values ? signedTemp(values.temperatureC) : "—"}
          </span>
          <span className="v2app-telemetry__label">темп.</span>
        </div>
        <div className="v2app-telemetry__cell">
          <span className="stencil v2app-telemetry__num" data-v2-works-count="1">
            {count}
          </span>
          <span className="v2app-telemetry__label">работ</span>
        </div>
      </div>
      <p className="v2app-telemetry__mono">{wind}</p>
      <p className="v2app-telemetry__mono">{precip}</p>
      <p className="v2app-telemetry__mono">{stamp}</p>
    </div>
  );
}
