"use client";

// ── Блок 4 · /v2/app · КАРТОЧКА ДОМА ───────────────────────────────────────
//
// Нижний лист 55 %: один корень `#building-sheet` с контрактными атрибутами
// (`data-sheet`, `data-v2-card`, `data-v2-card-tenure`), шапка с табом и
// кнопкой закрытия 44×44, тело:
//   1. индекс — крупный Stencil, вердикт, полоса 4 px;
//   2. расшифровка балла — три главных фактора и пропуски данных (v1 `v2Reasons`);
//   3. «Рядом» — пять категорий: расстояние в метрах и минуты пешком (`nearbyRows`);
//   4. маршруты — переключатель слоя `routes`; изохрона 15 мин — честный статус,
//      в v2 она не рисуется (движок держит `layout: none`);
//   5. паспорт дома — год, этажность, высота, тон, источник, ссылка.
// Без разбивки (3D-сцена отдаёт `breakdown: null`) расшифровку и «Рядом» не
// выдумываем: пишем, что расчёта нет.

import {
  isCompactBreakdown,
  v2Reasons,
  v2Verdict,
  type SelectedBuilding,
} from "../../building-sheet";
import { NEARBY_LABELS, nearbyRows } from "../../nearby";
import type { V2Tenure } from "./session";

/** Подписи строк «Рядом»: метро и платформы — одна категория транспорта. */
const NEARBY_TITLES: Record<string, string> = {
  ...NEARBY_LABELS,
  transport: "Метро и платформы",
};

const TONE_MARK: Record<string, string> = { good: "+", bad: "−", neutral: "·" };

export type BuildingCardProps = {
  selected: SelectedBuilding | null;
  tenure: V2Tenure | null;
  routesOn: boolean;
  onToggleRoutes: () => void;
  onClose: () => void;
};

/** Строка индекса — формат, по которому проверяет e2e: «Индекс окружения». */
function scoreLabel(index: number | null): string {
  if (index === null) return "Индекс окружения · нет данных";
  return `Индекс окружения · ${index.toFixed(1)} из 10`;
}

export default function BuildingCardV2({
  selected,
  tenure,
  routesOn,
  onToggleRoutes,
  onClose,
}: BuildingCardProps) {
  const sheetOpen = selected !== null;
  const breakdown = selected?.breakdown ?? null;
  const compact = isCompactBreakdown(breakdown) ? breakdown : null;
  const index = selected?.index ?? null;
  const reasons = compact && selected ? v2Reasons(compact, selected.year) : null;
  const nearby = breakdown ? nearbyRows(breakdown.bonuses, NEARBY_TITLES) : null;
  const fillPercent = index === null ? 0 : Math.min(10, Math.max(0, index)) * 10;

  return (
    <section
      id="building-sheet"
      data-sheet={sheetOpen ? "open" : "closed"}
      data-v2-card="1"
      data-v2-card-tenure={tenure ?? "unknown"}
      className="v2app-sheet"
      aria-hidden={!sheetOpen}
      aria-label="Карточка объекта"
    >
      <div className="v2app-sheet__bar">
        <span className="v2app-sheet__tab" data-v2-card-tab="1">
          ОБЪЕКТ · РАБОТЫ
        </span>
        <button
          type="button"
          className="v2app-sheet__close"
          data-v2-card-close="1"
          aria-label="Закрыть карточку"
          tabIndex={sheetOpen ? 0 : -1}
          onClick={onClose}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>

      <div className="v2app-sheet__body">
        {selected ? (
          <>
            <h2 className="v2app-address" data-v2-card-address="1">
              {selected.address ?? "Адрес не указан"}
            </h2>

            <div className="v2app-index-row">
              <span className="stencil v2app-index" data-v2-card-index="1">
                {index === null ? "—" : index.toFixed(1)}
              </span>
              <div className="v2app-index-row__text">
                <p className="v2app-score" data-v2-card-score="1">
                  {scoreLabel(index)}
                </p>
                <p className="v2app-verdict" data-v2-card-verdict="1">
                  {v2Verdict(index)}
                </p>
              </div>
            </div>
            <div
              className="v2app-progress"
              data-v2-card-progress="1"
              role="meter"
              aria-label="Индекс окружения из 10"
              aria-valuemin={0}
              aria-valuemax={10}
              aria-valuenow={index ?? 0}
            >
              <span className="v2app-progress__fill" style={{ width: `${fillPercent}%` }} />
            </div>

            <section className="v2app-card-block" data-v2-card-breakdown="1">
              <h3 className="v2app-card-block__title">Расшифровка балла</h3>
              {reasons ? (
                <>
                  <ul className="v2app-reasons">
                    {reasons.reasons.map((reason) => (
                      <li key={reason.key} className="v2app-reasons__item" data-tone={reason.tone}>
                        <span className="v2app-reasons__mark" aria-hidden="true">
                          {TONE_MARK[reason.tone] ?? "·"}
                        </span>
                        <span>{reason.text}</span>
                      </li>
                    ))}
                  </ul>
                  {reasons.missing.length > 0 && (
                    <p className="v2app-card-note">
                      Нет данных: {reasons.missing.join("; ")}.
                    </p>
                  )}
                </>
              ) : (
                <p className="v2app-card-note" data-v2-card-breakdown-empty="1">
                  Разбивка не рассчитана для этого дома в этом режиме. Откройте дом в 2D.
                </p>
              )}
            </section>

            <section className="v2app-card-block" data-v2-card-nearby="1">
              <h3 className="v2app-card-block__title">Рядом</h3>
              {nearby ? (
                <table className="v2app-nearby">
                  <tbody>
                    {nearby.map((row) => (
                      <tr key={row.key} data-v2-nearby-key={row.key}>
                        <th scope="row">{row.label}</th>
                        <td>{row.distanceM === null ? "нет данных" : `${row.distanceM} м`}</td>
                        <td>{row.minutes === null ? "—" : `${row.minutes} мин`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="v2app-card-note">Расстояния для этого дома не рассчитаны.</p>
              )}
            </section>

            <section className="v2app-card-block" data-v2-card-routes="1">
              <h3 className="v2app-card-block__title">Маршруты</h3>
              <button
                type="button"
                role="switch"
                aria-checked={routesOn}
                aria-label="Маршруты до объектов"
                className="v2app-card-row"
                data-v2-card-routes-toggle="1"
                data-on={routesOn ? "1" : "0"}
                onClick={onToggleRoutes}
              >
                <span>Маршруты до объектов</span>
                <span className="v2app-switch" data-on={routesOn ? "1" : "0"} aria-hidden="true" />
              </button>
              <div className="v2app-card-row v2app-card-row--static" data-v2-card-isochrone="1">
                <span>Изохрона · 15 мин пешком</span>
                <span className="v2app-card-note">в v2 не рисуется</span>
              </div>
            </section>

            <dl className="v2app-facts">
              <div className="v2app-facts__row">
                <dt className="v2app-facts__key">Год постройки</dt>
                <dd className="v2app-facts__value">
                  {selected.year === null ? "—" : String(selected.year)}
                </dd>
              </div>
              {/* Этажность из тайла. 0 — высоты в данных нет (сцена
                  дорисовывает 12 м), 1 — этажи × 3 м, 2 — измерение. */}
              <div className="v2app-facts__row">
                <dt className="v2app-facts__key">Этажность</dt>
                <dd className="v2app-facts__value" data-v2-card-levels="1">
                  {selected.levels === null || selected.levels === undefined
                    ? "—"
                    : `${selected.levels} эт.`}
                </dd>
              </div>
              {selected.heightSource === 1 ? (
                <p className="v2app-sheet__hint" data-v2-card-height-note="1">
                  Высота оценена: этажи × 3 м.
                </p>
              ) : null}
              {selected.heightSource === 0 ? (
                <p className="v2app-sheet__hint" data-v2-card-height-note="1">
                  Высота оценена: в данных её нет, сцена ставит 12 м.
                </p>
              ) : null}
              {/* P3.6e: жилой/нежилой в тайлах нет — пишем только то, что
                  знаем: дом есть в компактном индексе или данных нет. */}
              <div className="v2app-facts__row">
                <dt className="v2app-facts__key">Дом</dt>
                <dd className="v2app-facts__value" data-v2-card-tenure-value="1">
                  {tenure === "home" ? "жилой дом" : "жилой/нежилой не указан"}
                </dd>
              </div>
              <div className="v2app-facts__row">
                <dt className="v2app-facts__key">Источник</dt>
                <dd className="v2app-facts__value">data.mos.ru · ГИС ЖКХ</dd>
              </div>
              <div className="v2app-facts__row">
                <dt className="v2app-facts__key">Ссылка</dt>
                <dd className="v2app-facts__value">?building={selected.id}</dd>
              </div>
            </dl>
          </>
        ) : (
          <p className="v2app-sheet__hint">
            Ткните в дом на карте или найдите адрес поиском — карточка откроется
            этим листом.
          </p>
        )}
      </div>
    </section>
  );
}
