"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ICON_PATHS, type IconKey } from "./icons";
import { Chip, ChipButton } from "./design";
import { layerAvailable } from "./layers/availability";
import { factsStore, initialFacts } from "./layers/facts-store";
import { LAYERS } from "./layers/registry";

export type LayerKey =
  | "weather"
  | "shadows"
  | "works"
  | "schools"
  | "kindergartens"
  | "parks"
  | "metro"
  | "shops"
  | "redzones"
  | "routes";

export type Visibility = Record<LayerKey, boolean>;

/** «Включён по умолчанию» для чипов, чей слой живёт в движке карты. */
const ENGINE_DEFAULTS = {
  schools: true,
  kindergartens: true,
  parks: true,
  metro: true,
  shops: false,
  redzones: true,
  routes: false,
} as const;

/** Состояние чипа по умолчанию объявляет сам слой (`defaultVisible`). */
function layerDefault(key: LayerKey): boolean {
  const layer = LAYERS.find((item) => item.visibilityKey === key);
  if (!layer) throw new Error(`чип «${key}» не привязан к слою в реестре`);
  return layer.defaultVisible;
}

export const DEFAULT_VISIBILITY: Visibility = {
  ...ENGINE_DEFAULTS,
  weather: layerDefault("weather"),
  // Тени — тяжёлый слой (пересчёт по кадру), поэтому по умолчанию выключен.
  shadows: layerDefault("shadows"),
  // Работы — 4109 объектов из набора 2855: по умолчанию не грузим их всем.
  works: layerDefault("works"),
};

const ITEMS: {
  key: LayerKey;
  label: string;
  icon: IconKey;
  /** Переключать кнопкой-пилюлей, а не настоящим чекбоксом. */
  button?: boolean;
}[] = [
  { key: "weather", label: "Погода и ветер", icon: "wind" },
  { key: "shadows", label: "Тени и пыль", icon: "shadows" },
  { key: "works", label: "Стройки и работы", icon: "works", button: true },
  { key: "schools", label: "Школы", icon: "school" },
  { key: "kindergartens", label: "Сады", icon: "kindergarten" },
  { key: "parks", label: "Парки", icon: "park" },
  { key: "metro", label: "Метро", icon: "subway_entrance" },
  { key: "shops", label: "Магазины", icon: "shop" },
  { key: "redzones", label: "Красные зоны", icon: "redzones" },
  { key: "routes", label: "Маршруты", icon: "routes" },
];

/**
 * D1: группы-аккордеоны мобильной панели. Ключи — те же чипы, что в колонке:
 * внутри группы рисуется тот же `Chip`/`ChipButton`, поэтому семантика и
 * подписи не расходятся с десктопом. Группа без доступных слоёв не рисуется.
 */
type GroupKey = "atmosphere" | "city" | "events";

const GROUPS: { key: GroupKey; title: string; layers: LayerKey[] }[] = [
  { key: "atmosphere", title: "Погода и атмосфера", layers: ["weather", "shadows"] },
  {
    key: "city",
    title: "Город",
    layers: ["schools", "kindergartens", "parks", "metro", "shops"],
  },
  { key: "events", title: "События", layers: ["works", "redzones", "routes"] },
];

/** Свёрнутая пилюля: габариты ≤ 180×48 (приёмка D1), высота — под палец. */
const PILL_WIDTH = 150;
const PILL_HEIGHT = 44;
const PANEL_MAX_WIDTH = 300;

function LayerIcon({ d }: { d: string }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0 text-icon"
      aria-hidden
    >
      <path d={d} />
    </svg>
  );
}

function Chevron({ open: isOpen }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 text-icon transition-transform duration-slow motion-reduce:transition-none ${
        isOpen ? "rotate-180" : ""
      }`}
      aria-hidden
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/**
 * Мобильный режим определяется настоящим media query, а не CSS-дублем:
 * на десктопе в DOM остаётся ровно прежняя колонка чипов (91 существующий
 * тест жмёт их по подписи), на мобильном — пилюля с аккордеонами.
 * Серверный снимок — «десктоп»: гидрация совпадает с prerender, а колонка
 * до переключения скрыта `hidden md:flex`, поэтому на телефоне не мигает.
 */
function useIsMobile(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia("(max-width: 767px)");
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(max-width: 767px)").matches,
    () => false,
  );
}

export default function LayersPanel({
  visibility,
  onToggle,
}: {
  visibility: Visibility;
  onToggle: (key: LayerKey) => void;
}) {
  // S9: чип недоступного слоя не показываем. Пока факты грузятся, `available`
  // возвращает true — панель не мигает на каждой загрузке страницы.
  const facts = useSyncExternalStore(
    factsStore.subscribe,
    factsStore.get,
    () => initialFacts,
  );
  const mobile = useIsMobile();

  // Свёрнута ли мобильная панель и какая группа раскрыта (максимум одна).
  const [open, setOpen] = useState(false);
  const [openGroup, setOpenGroup] = useState<GroupKey | null>(null);
  // Геометрия морфа: пилюля → панель. Ширина/высота — настоящие (не scale).
  const [panelWidth, setPanelWidth] = useState(PILL_WIDTH);
  const [panelHeight, setPanelHeight] = useState(PILL_HEIGHT);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);

  const available = (key: LayerKey): boolean => {
    const layer = LAYERS.find((item) => item.visibilityKey === key);
    return !layer || layerAvailable(layer, facts);
  };
  const groups = GROUPS.map((group) => ({
    ...group,
    items: group.layers
      .map((key) => ITEMS.find((item) => item.key === key))
      .filter((item): item is (typeof ITEMS)[number] => Boolean(item))
      .filter((item) => available(item.key)),
  })).filter((group) => group.items.length > 0);
  const enabledCount = ITEMS.filter(
    (item) => available(item.key) && visibility[item.key],
  ).length;

  // Ширина панели зависит от экрана: на 390 px — 300 px, на узких — впритык.
  useEffect(() => {
    const update = () =>
      setPanelWidth(Math.min(PANEL_MAX_WIDTH, window.innerWidth - 24));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  // Высоту панели мерим по содержимому: `height` должен быть числом, иначе
  // width/height не анимируются (морф — геометрия, а не transform: scale).
  // Замер — следующим кадром: первый кадр открытия рисует высоту пилюли,
  // иначе браузер не увидит стартового значения и анимации не будет.
  useEffect(() => {
    if (!mobile || !open) return;
    const id = window.requestAnimationFrame(() => {
      const content = contentRef.current;
      if (!content) return;
      setPanelHeight(PILL_HEIGHT + content.scrollHeight);
    });
    return () => window.cancelAnimationFrame(id);
  }, [mobile, open, openGroup, panelWidth, facts]);

  const close = () => {
    setOpen(false);
    setOpenGroup(null);
    setPanelHeight(PILL_HEIGHT);
    window.requestAnimationFrame(() => pillRef.current?.focus());
  };

  // Закрытие: Escape и тап вне панели. Фокус возвращается на пилюлю.
  useEffect(() => {
    if (!mobile || !open) return;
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
  }, [mobile, open]);

  const toggleOpen = () => {
    if (open) {
      close();
      return;
    }
    // Раскрытая панель всегда показывает одну группу: пустых аккордеонов нет.
    setOpenGroup(groups[0]?.key ?? null);
    setOpen(true);
  };

  const chipFor = ({
    key,
    label,
    icon,
    button,
  }: (typeof ITEMS)[number]) => {
    const content = (
      <>
        <LayerIcon d={ICON_PATHS[icon]} />
        <span>{label}</span>
      </>
    );
    // Слой работ — кнопка-переключатель: он не чекбокс формы, а
    // включение слоя по клику (ChipButton, тот же материал, aria-pressed).
    return button ? (
      <ChipButton
        key={key}
        data-layer-chip={key}
        checked={visibility[key]}
        onToggle={() => onToggle(key)}
      >
        {content}
      </ChipButton>
    ) : (
      <Chip
        key={key}
        data-layer-chip={key}
        checked={visibility[key]}
        onToggle={() => onToggle(key)}
      >
        {content}
      </Chip>
    );
  };

  // Десктоп (≥768 px): прежняя колонка из 10 чипов, без единого изменения.
  // Классы колонки — исходные; `hidden md:flex` нужен только чтобы на
  // телефоне prerender-разметка не мигала до гидрации (на десктопе display
  // остаётся flex).
  if (!mobile) {
    return (
      <div className="absolute left-3 top-[4.5rem] z-10 hidden max-w-[calc(100%-1.5rem)] flex-col items-start gap-1.5 xl:top-3 md:flex">
        <div className="flex flex-col items-start gap-1.5">
          {ITEMS.map((item) => (available(item.key) ? chipFor(item) : null))}
        </div>
      </div>
    );
  }

  return (
    <div className="absolute left-3 top-[4.5rem] z-10">
      <div
        ref={containerRef}
        data-layers-panel="1"
        data-state={open ? "open" : "closed"}
        // Морф: width/height/border-radius — настоящие геометрические
        // свойства, transition ведёт пружинная кривая. transform: scale не
        // используется — иначе текст и иконки «плывут».
        style={{
          width: open ? panelWidth : PILL_WIDTH,
          height: open ? panelHeight : PILL_HEIGHT,
        }}
        className={`overflow-hidden bg-panel text-ink shadow-plate backdrop-blur transition-[width,height,border-radius] duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] motion-reduce:transition-none ${
          open ? "rounded-plate" : "rounded-pill"
        }`}
      >
        <button
          ref={pillRef}
          type="button"
          data-layers-pill="1"
          aria-expanded={open}
          aria-controls="layers-panel-groups"
          aria-haspopup="dialog"
          onClick={toggleOpen}
          title="Слои карты: погода, город, события"
          className="flex h-11 w-full cursor-pointer items-center gap-1.5 px-3 text-12 font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
        >
          <span className="whitespace-nowrap">Слои · {enabledCount}</span>
          <span className="ml-auto flex items-center">
            <Chevron open={open} />
          </span>
        </button>

        <div
          ref={contentRef}
          id="layers-panel-groups"
          className={`flex flex-col gap-0.5 px-2 pb-2 transition-opacity duration-200 motion-reduce:transition-none ${
            open ? "visible opacity-100" : "invisible opacity-0"
          }`}
        >
          {groups.map((group) => {
            const groupOpen = open && openGroup === group.key;
            const bodyId = `layers-group-${group.key}`;
            return (
              <div key={group.key} data-layers-group-wrap={group.key}>
                <button
                  type="button"
                  data-layers-group={group.key}
                  aria-expanded={groupOpen}
                  aria-controls={bodyId}
                  onClick={() =>
                    setOpenGroup((current) =>
                      current === group.key ? null : group.key,
                    )
                  }
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-control px-2 py-1.5 text-12 font-semibold text-ink transition-colors hover:bg-track focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
                >
                  <span className="whitespace-nowrap">{group.title}</span>
                  <span className="ml-auto flex items-center">
                    <Chevron open={groupOpen} />
                  </span>
                </button>
                <div
                  id={bodyId}
                  data-layers-group-body={group.key}
                  className={`items-start gap-1.5 pb-1 pl-1 pt-1 ${
                    groupOpen ? "flex flex-col" : "hidden"
                  }`}
                >
                  {group.items.map((item) => chipFor(item))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
