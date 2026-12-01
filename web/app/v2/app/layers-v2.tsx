"use client";

// ── Блок 3 · /v2/app · ОСТРОВ 3: ПЛОСКАЯ ПАНЕЛЬ СЛОЁВ ──────────────────────
//
// Вместо двойного аккордеона — строки слоёв: бейдж-число слева, название,
// переключатель справа. Строка ≥ 44 px, бейдж Martian Mono 12 px.
//   · погода — бейдж: температура сейчас;
//   · стройки — бейдж: число объектов; при `stale` дата среза — рядом;
//   · инфраструктура — составной слой: школы, сады, парки, метро (ключи движка
//     `poi-*`). Бейдж «n/4» — сколько из них включено; клик гасит/зажигает все;
//   · маршруты, тени — бейдж «—»: у них нет числа на уровне панели.
// На телефоне (<768 px) список сворачивается под пилюлю «Слои · 5»; на
// десктопе — виден всегда. Доступность — по фактам, как было.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { LayerKey, Visibility } from "../../layers-panel";
import { layerAvailable } from "../../layers/availability";
import { factsStore, initialFacts } from "../../layers/facts-store";
import { LAYERS } from "../../layers/registry";
import {
  signedTemp,
  useFacts,
  useWeatherSnapshot,
  useWorksState,
  WORKS_FALLBACK_COUNT,
} from "./island-data-v2";

/** Ключи движка, из которых состоит «Инфраструктура» (см. POI_LAYER_DEFS). */
const INFRA_KEYS: LayerKey[] = ["schools", "kindergartens", "parks", "metro"];

/** Пять строк панели — то самое число на пилюле («Слои · 5»). */
export const V2_LAYER_COUNT = 5;

/** Доступность ключа по фактам: тот же ответ, что у хоста слоёв. */
function layerEnabled(key: LayerKey, facts: ReturnType<typeof factsStore.get>): boolean {
  const layer = LAYERS.find((item) => item.visibilityKey === key);
  // Ключи движка (`routes`, POI) живут не в реестре плагинов — доступны всегда.
  return !layer || layerAvailable(layer, facts);
}

type Row = {
  chip: string;
  label: string;
  keys: LayerKey[];
  badge: string;
  /** Дата среза — только для слоя работ при `stale`. */
  date: string | null;
};

export default function LayersV2({
  visibility,
  onToggle,
}: {
  visibility: Visibility;
  onToggle: (key: LayerKey) => void;
}) {
  const facts = useFacts();
  const snapshot = useWeatherSnapshot();
  const works = useWorksState();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);

  const close = () => {
    setOpen(false);
    window.requestAnimationFrame(() => pillRef.current?.focus());
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current?.contains(event.target as Node)) return;
      close();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const infraOn = INFRA_KEYS.filter((key) => visibility[key]).length;
  const worksCount = works.data ? works.data.objects : WORKS_FALLBACK_COUNT;
  const rows: Row[] = [
    {
      chip: "weather",
      label: "Погода и ветер",
      keys: ["weather"],
      badge: snapshot ? signedTemp(snapshot.temperatureC) : "—",
      date: null,
    },
    {
      chip: "works",
      label: "Стройки и работы",
      keys: ["works"],
      badge: String(worksCount),
      // Канон: `stale` не блокирует работы — показываем дату среза из meta.json.
      date: facts.status === "stale" ? facts.clock : null,
    },
    {
      chip: "infra",
      label: "Инфраструктура",
      keys: INFRA_KEYS,
      badge: `${infraOn}/${INFRA_KEYS.length}`,
      date: null,
    },
    { chip: "routes", label: "Маршруты", keys: ["routes"], badge: "—", date: null },
    { chip: "shadows", label: "Тени и пыль", keys: ["shadows"], badge: "—", date: null },
  ];

  // Строка гасит/зажигает все свои ключи разом: переключаем только те, что
  // сейчас в другом состоянии, — `onToggle` меняет по одному ключу.
  const toggleRow = (row: Row, on: boolean) => {
    for (const key of row.keys) {
      if (visibility[key] === on) onToggle(key);
    }
  };

  return (
    <section
      ref={containerRef}
      className="v2app-island v2app-layers"
      data-v2-layers="1"
      data-open={open ? "1" : "0"}
    >
      <button
        ref={pillRef}
        type="button"
        className="v2app-pill"
        data-v2-layers-pill="1"
        aria-expanded={open}
        aria-controls="v2app-layers-list"
        title="Слои карты: погода, стройки, инфраструктура, маршруты, тени"
        onClick={() => setOpen((current) => !current)}
      >
        <span data-v2-layers-count="1">Слои · {V2_LAYER_COUNT}</span>
        <span className="v2app-pill__chevron" aria-hidden="true">
          {open ? "−" : "+"}
        </span>
      </button>

      <div
        id="v2app-layers-list"
        className="v2app-layers__list"
        data-v2-layers-panel="1"
        role="group"
        aria-label="Слои карты"
      >
        {rows.map((row) => {
          const available = row.keys.some((key) => layerEnabled(key, facts));
          const on = row.keys.some((key) => visibility[key]);
          return (
            <button
              key={row.chip}
              type="button"
              className="v2app-row"
              data-v2-chip={row.chip}
              data-on={on ? "1" : "0"}
              role="switch"
              aria-checked={on}
              aria-label={row.label}
              disabled={!available}
              onClick={() => toggleRow(row, on)}
            >
              <span className="v2app-badge" data-v2-badge={row.chip} aria-hidden="true">
                {row.badge}
              </span>
              <span className="v2app-row__name">{row.label}</span>
              {!available && <span className="v2app-row__off">нет данных</span>}
              {row.date && <span className="v2app-row__date">{row.date}</span>}
              <span
                className="v2app-switch"
                data-on={on && available ? "1" : "0"}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
    </section>
  );
}
