"use client";

// ── P3.1b · /v2/app · ПЕРВЫЙ ЭКРАН V2 (структура «4 острова») ──────────────
//
// Блок 3: карта — весь экран, центр свободен. По углам и краям — четыре
// острова с рамкой 1 px ink, без скруглений и теней:
//   1. верх-лево   — телеметрия: бренд, темп., работы, ветер, осадки, срез;
//   2. верх-право  — поиск 44×44 и переключатель 2D/3D;
//   3. низ-лево    — плоская панель слоёв с бейджами-числами;
//   4. низ         — служебный футер: таймлайн с тиками, код, «Сейчас».
// Блок 4: карточка дома — нижний лист 55 % с id="building-sheet" (модуль
// `building-card-v2.tsx`), поверх островов.

import BuildingCardV2 from "./building-card-v2";
import LayerHostV2 from "./LayerHostV2";
import LayersV2 from "./layers-v2";
import { V2_PALETTE, V2_TONES } from "./palette-v2";
import PerfHudV2, { usePerfFlag } from "./perf-hud-v2";
import PlateOverlay, { usePlateMode } from "./plate-v2";
import SceneToggleV2 from "./scene-toggle-v2";
import SearchV2 from "./search-v2";
import { useFacadeTone, useV2Session } from "./session";
import SheetOverlay, { useSheetMode } from "./sheet-v2";
import { useSkyMode } from "./sky-v2";
import TelemetryV2 from "./telemetry-v2";
import TimelineV2 from "./timeline-v2";

/** Легенда — те же HEX, что в палитре карты (не «похожие на глаз»). */
const legendRows = (wallHex: string) => [
  { key: "home", label: "ДОМА", hex: wallHex },
  { key: "water", label: "ВОДА", hex: V2_PALETTE.water },
  { key: "green", label: "ЗЕЛЕНЬ", hex: V2_PALETTE.park },
  { key: "works", label: "СТРОЙКИ", hex: V2_PALETTE.redzone },
];

export default function AppScreen() {
  const session = useV2Session();
  // P3.4: бумажный лист — вариант кадра за `?sheet=marks|full`. По умолчанию
  // `off`: `SheetOverlay` не рендерится вовсе (0 элементов), а сцена не меняет
  // ни размеров, ни фона.
  const sheetMode = useSheetMode();
  // P3.4: тон «стена/крыша» из `?tone=soft|hard` — тем же тоном красим
  // плашку «ДОМА» в легенде, чтобы HEX на экране не врал.
  const tone = useFacadeTone();
  // P3.5: плита-основание — тёмный торец за `?plate=edge|plate`. По умолчанию
  // `off`: `PlateOverlay` не рендерится вовсе (0 элементов), канвас не меняет
  // размеров, контролы стоят там же, где без плиты.
  const plateMode = usePlateMode();
  // P3.6b: погода оверлеем — `?sky=off|auto|clear|rain|snow|fog`; по умолчанию
  // `off`, то есть кадр не меняется ни на пиксель.
  const sky = useSkyMode();
  // P3.6b: `?perf=1` — fps и p95 в шапке острова (замер владельца на телефоне).
  const perf = usePerfFlag();

  return (
    <div className="v2app" data-v2="app">
      <main
        className="v2app-stage"
        data-sheet-mode={sheetMode}
        data-plate-mode={plateMode}
        aria-label="Карта Москвы — первый экран v2"
      >
        <div ref={session.containerRef} className="v2app-canvas" data-v2-map="1" />

        <div className="v2app-hazard" data-v2-hazard="1" aria-hidden="true" />

        {/* Остров 1 — телеметрия. Легенда (только десктоп) — внутри того же
            острова, отдельной рамкой не выносится. */}
        <section
          className="v2app-island v2app-island--tl"
          data-v2-telemetry="1"
          aria-label="Телеметрия города"
        >
          {/* P3.6d: под ?perf=1 место в шапке важнее бренда — HUD с числами. */}
          <header className="v2app-bar" data-v2-bar="1">
            <span className="v2app-brand">{perf ? "ПУЛЬС" : "ПУЛЬС МОСКВЫ"}</span>
            {perf ? (
              <PerfHudV2 />
            ) : (
              <span className="v2app-meta">MODEL-02 · 28.11.2026</span>
            )}
          </header>

          <TelemetryV2 minutes={session.clockMinutes} />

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
        </section>

        {/* Остров 2 — навигация: поиск 44×44 и переключатель 2D/3D. */}
        <nav className="v2app-island v2app-island--tr" data-v2-nav="1" aria-label="Поиск и режим сцены">
          <SearchV2
            items={session.searchItems}
            onSelect={(id) => session.selectRef.current?.(id)}
            onSearch={() => void session.loadSearchIndexRef.current?.()}
          />
          <SceneToggleV2 />
        </nav>

        {/* Слои карты: реестр v1 сам знает, что подключать и что рисовать.
            P3.3: без canvas-атмосферы v1 — частицы в v2 не рисуются. */}
        <LayerHostV2
          visible={session.visible}
          theme="light"
          minutes={session.clockMinutes}
          sky={sky}
        />

        {/* P3.5: плита-основание — тёмный торец с hazard-кантом. Только DOM,
            z ниже листа: карта → плита → бумага → острова → лист. */}
        <PlateOverlay mode={plateMode} />

        {/* P3.4: бумажный лист/рамка/кроп-марки/линейки — только DOM, поверх
            канваса и целиком прозрачен для указателя. */}
        <SheetOverlay mode={sheetMode} />

        {/* Низ: острова 3 (слои) и 4 (служебный футер) — одна колонка. */}
        <div className="v2app-bottom">
          <LayersV2 visibility={session.visible} onToggle={session.toggleLayer} />

          {/* Остров 4 — служебный футер: тики, таймлайн, код, дата, «Сейчас». */}
          <footer className="v2app-dock service-footer" data-v2-dock="1">
            <div className="service-footer__ticks" aria-hidden="true" />
            <TimelineV2
              minutes={session.clockMinutes}
              nowMinutes={session.nowMinutes}
              onChange={session.changeClockMinutes}
            />
            <div className="service-footer__meta">
              <span className="service-footer__code" aria-hidden="true">
                × 0286 93
              </span>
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
            </div>
          </footer>
        </div>

        <BuildingCardV2
          selected={session.selected}
          tenure={session.tenure}
          routesOn={session.visible.routes}
          onToggleRoutes={() => session.toggleLayer("routes")}
          onClose={() => session.deselectRef.current?.()}
        />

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
    </div>
  );
}
