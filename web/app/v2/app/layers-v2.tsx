"use client";

// ── P3.1b · /v2/app · СЛОИ ─────────────────────────────────────────────────
//
// Пилюля «Слои · 4» 44 px в доке → панель 300×300 с тремя аккордеонами
// (Погода и ветер / Стройки и работы / Тени и пыль). В свёрнутом состоянии
// видимых чипов НОЛЬ: строки панели в DOM не рендерятся, пока она закрыта.
//
// Переключение — не имитация: ключи те же, что у v1-чипов (`Visibility`), а
// эффект даёт настоящий контракт слоёв v1: реестр `layers/registry.ts`
// (погода, тени, работы) и ключ `routes`, которым движок гасит/зажигает
// слои маршрутов выбранного дома (engine.ts → applyVisibility). Доступность
// слоя спрашиваем тем же `layerAvailable` (S9: нет данных — нет слоя).

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { LayerKey, Visibility } from "../../layers-panel";
import { layerAvailable } from "../../layers/availability";
import { factsStore, initialFacts } from "../../layers/facts-store";
import { LAYERS } from "../../layers/registry";

type Row = { key: LayerKey; label: string };
type Group = { key: string; title: string; rows: Row[] };

/** 4 слоя в трёх группах — то самое число на пилюле («Слои · 4»). */
const GROUPS: Group[] = [
  {
    key: "weather",
    title: "Погода и ветер",
    rows: [{ key: "weather", label: "Погода и ветер" }],
  },
  {
    key: "works",
    title: "Стройки и работы",
    rows: [
      { key: "works", label: "Стройки и работы" },
      { key: "routes", label: "Маршруты" },
    ],
  },
  {
    key: "shadows",
    title: "Тени и пыль",
    rows: [{ key: "shadows", label: "Тени и пыль" }],
  },
];

export const V2_LAYER_COUNT = GROUPS.reduce(
  (sum, group) => sum + group.rows.length,
  0,
);

/** Доступность ключа по фактам: тот же ответ, что у хоста слоёв. */
function layerEnabled(key: LayerKey, facts: ReturnType<typeof factsStore.get>): boolean {
  const layer = LAYERS.find((item) => item.visibilityKey === key);
  // «Маршруты» живут в движке, а не в реестре плагинов: ключ настоящий
  // (engine.ts читает `visible.routes`), поэтому доступен всегда.
  return !layer || layerAvailable(layer, facts);
}

export default function LayersV2({
  visibility,
  onToggle,
}: {
  visibility: Visibility;
  onToggle: (key: LayerKey) => void;
}) {
  const facts = useSyncExternalStore(
    factsStore.subscribe,
    factsStore.get,
    () => initialFacts,
  );
  const [open, setOpen] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(GROUPS[0].key);
  const containerRef = useRef<HTMLDivElement | null>(null);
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
  }, [open]);

  return (
    <div className="v2app-layers" ref={containerRef} data-v2-layers="1">
      <button
        ref={pillRef}
        type="button"
        className="v2app-pill"
        data-v2-layers-pill="1"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls="v2app-layers-panel"
        title="Слои карты: погода, стройки, тени, маршруты"
        onClick={() => setOpen((current) => !current)}
      >
        <span data-v2-layers-count="1">Слои · {V2_LAYER_COUNT}</span>
        <span className="v2app-pill__chevron" aria-hidden="true">
          {open ? "−" : "+"}
        </span>
      </button>

      {open && (
        <div
          id="v2app-layers-panel"
          className="v2app-layers__panel"
          data-v2-layers-panel="1"
          role="dialog"
          aria-label="Слои карты"
        >
          <div className="v2app-layers__head">
            <span className="v2app-layers__title">Слои карты</span>
            <span className="v2app-layers__meta">
              {V2_LAYER_COUNT} слоя · {GROUPS.length} группы
            </span>
          </div>

          <div className="v2app-layers__groups">
            {GROUPS.map((group) => {
              const expanded = openGroup === group.key;
              return (
                <div key={group.key} className="v2app-group">
                  <button
                    type="button"
                    className="v2app-group__head"
                    data-v2-group={group.key}
                    aria-expanded={expanded}
                    aria-controls={`v2app-group-${group.key}`}
                    onClick={() =>
                      setOpenGroup((current) =>
                        current === group.key ? null : group.key,
                      )
                    }
                  >
                    <span>{group.title}</span>
                    <span className="v2app-group__chevron" aria-hidden="true">
                      {expanded ? "−" : "+"}
                    </span>
                  </button>

                  {expanded && (
                    <div
                      id={`v2app-group-${group.key}`}
                      className="v2app-group__body"
                    >
                      {group.rows.map((row) => {
                        const available = layerEnabled(row.key, facts);
                        const on = visibility[row.key];
                        return (
                          <button
                            key={row.key}
                            type="button"
                            className="v2app-row"
                            data-v2-chip={row.key}
                            data-on={on ? "1" : "0"}
                            role="switch"
                            aria-checked={on}
                            aria-label={row.label}
                            disabled={!available}
                            onClick={() => onToggle(row.key)}
                          >
                            <span className="v2app-row__name">{row.label}</span>
                            {!available && (
                              <span className="v2app-row__off">нет данных</span>
                            )}
                            <span
                              className="v2app-switch"
                              data-on={on && available ? "1" : "0"}
                              aria-hidden="true"
                            />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <p className="v2app-layers__foot">
            Работает на контракте слоёв v1 · доступность по фактам
          </p>
        </div>
      )}
    </div>
  );
}
