"use client";

// ── P3.1b · /v2/app · ПЕРВЫЙ ЭКРАН V2 (структура A) ────────────────────────
//
// Карта — НАСТОЯЩИЙ MapLibre через движок v1 (`map/engine.ts`): те же слои,
// тайлы, POI, выбор дома, flyTo. Чром вокруг — тёмный и плоский: hazard 8 px,
// служебная полоса 40 px, поиск 44×44, док 56 px, таймлайн 64 px, нижний лист
// карточки 55 %. Тема карты принудительно светлая (чром тёмный за счёт
// токенов `design/skin-v2.css`, а не за счёт темы карты).
//
// Карточка — свой v2-контейнер: v1 `building-sheet.tsx` нельзя поставить
// как есть (его корень — fixed-док 45dvh с backdrop-blur и своим
// `id="building-sheet"`), а требование блока — лист 55 % ровно с этим id и
// закрытием 44. Данные в карточке настоящие: дом из движка (?building=),
// индекс окружения и год постройки; адрес — 22 px Unbounded. Ре-скин
// содержимого — P3.3.

import LayerHostV2 from "./LayerHostV2";
import LayersV2 from "./layers-v2";
import { V2_PALETTE, V2_TONES } from "./palette-v2";
import PerfHudV2, { usePerfFlag } from "./perf-hud-v2";
import PlateOverlay, { usePlateMode } from "./plate-v2";
import SearchV2 from "./search-v2";
import { useFacadeTone, useV2Session } from "./session";
import SheetOverlay, { useSheetMode } from "./sheet-v2";
import { useSkyMode } from "./sky-v2";
import TimelineV2 from "./timeline-v2";

/** Легенда — те же HEX, что в палитре карты (не «похожие на глаз»). */
const legendRows = (wallHex: string) => [
  { key: "home", label: "ДОМА", hex: wallHex },
  { key: "water", label: "ВОДА", hex: V2_PALETTE.water },
  { key: "green", label: "ЗЕЛЕНЬ", hex: V2_PALETTE.park },
  { key: "works", label: "СТРОЙКИ", hex: V2_PALETTE.redzone },
];

function scoreLabel(index: number | null): string {
  if (index === null) return "Индекс окружения · нет данных";
  return `Индекс окружения · ${index.toFixed(1)} из 10`;
}

export default function AppScreen() {
  const session = useV2Session();
  const selected = session.selected;
  const sheetOpen = selected !== null;
  // P3.6: тон «стена/крыша» из `?tone=soft|hard` — тем же тоном красим
  // плашку «ДОМА» в легенде, чтобы HEX на экране не врал.
  const tone = useFacadeTone();
  // P3.4: бумажный лист — вариант кадра за `?sheet=marks|full`. По умолчанию
  // `off`: `SheetOverlay` не рендерится вовсе (0 элементов), а сцена не меняет
  // ни размеров, ни фона.
  const sheetMode = useSheetMode();
  // P3.5: плита-основание — тёмный торец за `?plate=edge|plate`. По умолчанию
  // `off`: `PlateOverlay` не рендерится вовсе (0 элементов), канвас не меняет
  // размеров, контролы стоят там же, где без плиты.
  const plateMode = usePlateMode();
  // P3.6b: погода оверлеем — `?sky=off|auto|clear|rain|snow|fog`; по умолчанию
  // `off`, то есть кадр не меняется ни на пиксель.
  const sky = useSkyMode();
  // P3.6b: `?perf=1` — fps и p95 в служебной полосе (замер владельца на телефоне).
  const perf = usePerfFlag();

  return (
    <div className="v2app" data-v2="app" data-scene-tone={session.sceneTone ?? undefined}>
      <div className="v2app-hazard" data-v2-hazard="1" aria-hidden="true" />

      <header className="v2app-bar" data-v2-bar="1">
        {/* P3.6d: под ?perf=1 место в полосе важнее бренда — HUD с числами
            раньше обрезался справа; вне флага полоса прежняя. */}
        <span className="v2app-brand">{perf ? "ПУЛЬС" : "ПУЛЬС МОСКВЫ"}</span>
        {perf ? (
          <PerfHudV2 />
        ) : (
          <span className="v2app-meta">MODEL-02 · 28.11.2026</span>
        )}
      </header>

      <main
        className="v2app-stage"
        data-sheet-mode={sheetMode}
        data-plate-mode={plateMode}
        aria-label="Карта Москвы — первый экран v2"
      >
        <div ref={session.containerRef} className="v2app-canvas" data-v2-map="1" />

        <SearchV2
          items={session.searchItems}
          onSelect={(id) => session.selectRef.current?.(id)}
          onSearch={() => void session.loadSearchIndexRef.current?.()}
        />

        <aside className="v2app-legend" data-v2-legend="1" aria-label="Легенда карты">
          <h2 className="v2app-legend__title">ГДЕ ЧТО</h2>
          <ul className="v2app-legend__list">
            {legendRows(V2_TONES[tone].wall).map((item) => (
              <li className="v2app-legend__row" key={item.key}>
                <span
                  className="v2app-legend__swatch"
                  style={{ background: item.hex }}
                  aria-hidden="true"
                />
                <span className="v2app-legend__label">{item.label}</span>
                <span className="v2app-legend__hex">{item.hex.toUpperCase()}</span>
              </li>
            ))}
          </ul>
          <p className="v2app-legend__source">
            ЛОКАЛЬНЫЕ ТАЙЛЫ OSM · ДОМА И РАБОТЫ data.mos.ru
          </p>
        </aside>

        {/* Слои карты: реестр v1 сам знает, что подключать и что рисовать.
            P3.3: без canvas-атмосферы v1 — частицы в v2 не рисуются. */}
        <LayerHostV2
          visible={session.visible}
          theme="light"
          minutes={session.clockMinutes}
          sky={sky}
        />

        {/* P3.5: плита-основание — тёмный торец с hazard-кантом. Только DOM,
            z ниже листа: карта → плита → бумага → контролы. */}
        <PlateOverlay mode={plateMode} />

        {/* P3.4: бумажный лист/рамка/кроп-марки/линейки — только DOM, поверх
            канваса и целиком прозрачен для указателя. */}
        <SheetOverlay mode={sheetMode} />

        <section
          id="building-sheet"
          data-sheet={sheetOpen ? "open" : "closed"}
          data-v2-card="1"
          data-v2-card-tenure={session.tenure ?? "unknown"}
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
              onClick={() => session.deselectRef.current?.()}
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
                <p className="v2app-score" data-v2-card-score="1">
                  {scoreLabel(selected.index)}
                </p>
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
                      {session.tenure === "home"
                        ? "жилой дом"
                        : "жилой/нежилой не указан"}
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
                Ткните в дом на карте или найдите адрес поиском — карточка
                откроется этим листом.
              </p>
            )}
          </div>
        </section>

        {session.fatalError && (
          <p className="v2app-fatal" role="alert">
            {session.fatalError}
          </p>
        )}

        {session.deepLinkError && (
          <div className="v2app-toast" role="alert" data-v2-deeplink-error="1">
            <span className="v2app-toast__text">{session.deepLinkError}</span>
            <button
              type="button"
              className="v2app-toast__close"
              aria-label="Закрыть сообщение"
              onClick={session.clearDeepLinkError}
            >
              ×
            </button>
          </div>
        )}

        {session.notice && (
          <div className="v2app-toast" role="status">
            <span className="v2app-toast__text">{session.notice}</span>
          </div>
        )}
      </main>

      <TimelineV2
        minutes={session.clockMinutes}
        nowMinutes={session.nowMinutes}
        onChange={session.changeClockMinutes}
      />

      <footer className="v2app-dock" data-v2-dock="1">
        <LayersV2 visibility={session.visible} onToggle={session.toggleLayer} />
        <span className="v2app-license" title="Атрибуция данных карты">
          © OpenStreetMap · ODbL
        </span>
        <button
          type="button"
          className="v2app-now"
          data-v2-now="1"
          aria-pressed={session.clockMinutes === null}
          title="Вернуться к текущему времени"
          onClick={() => session.changeClockMinutes(null)}
        >
          Сейчас
        </button>
      </footer>
    </div>
  );
}
