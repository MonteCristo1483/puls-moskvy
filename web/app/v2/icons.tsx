// Иконки языка v2 — те же пути, что у v1: берём из app/icons.ts и не копируем.
// Отличие только в подаче: v1 рисует тонкий штрих, v2 — плоский силуэт
// (fill + толстый штрих с квадратными стыками) в квадратной плашке 44×44.
import { ICON_PATHS, PRECIP_PATHS, type PrecipIconKey } from "../icons";

/** Ключи осадков реэкспортируем: потребители языка берут тип отсюда, не из v1. */
export type { PrecipIconKey };

/** Восемь категорий плиты: школа, сад, парк, магазин, метро, работы, красные зоны, маршруты. */
export type V2IconKey =
  | "school"
  | "kindergarten"
  | "park"
  | "shop"
  | "subway_entrance"
  | "works"
  | "redzones"
  | "routes";

/** Поле плашки: кислотное, чёрное, красное, янтарное (работы), бумажное (+ стальное для данных). */
export type V2Field = "acid" | "ink" | "danger" | "works" | "paper" | "steel";

/**
 * Те же силуэты, но путями — для канваса (плашки POI на карте, см.
 * app/v2/map/plates.ts). Второго набора иконок в языке быть не должно:
 * карта рисует ровно то, что показывает плита.
 */
export const V2_ICON_PATHS: Record<V2IconKey, string> = ICON_PATHS;

/**
 * Линейные знаки (POI): у них нет силуэта — заливка съела бы окна, дверь и
 * рёбра. Рисуем обводкой 2, как в `app/icons.ts`; остальные категории — силуэт.
 */
const LINE_ICONS = new Set<V2IconKey>([
  "school",
  "kindergarten",
  "park",
  "shop",
  "subway_entrance",
]);

export function V2Glyph({
  name,
  size = 30,
}: {
  name: V2IconKey;
  size?: number;
}) {
  const line = LINE_ICONS.has(name);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      style={{ display: "block" }}
    >
      {/* Силуэтные пути v1: заливка делает силуэт, а тонкий штрих 1,4 закрывает
          стыки и щели. Линейные POI — только обводкой 2, без заливки. */}
      <path
        d={ICON_PATHS[name]}
        fill={line ? "none" : "currentColor"}
        stroke="currentColor"
        strokeWidth={line ? 2 : 1.4}
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

export function V2IconPlate({
  name,
  field,
  label,
}: {
  name: V2IconKey;
  field: V2Field;
  label: string;
}) {
  return (
    <figure className={`v2-ico v2-ico--${field}`} data-v2-icon={name}>
      <span className="v2-ico__plate">
        <V2Glyph name={name} />
      </span>
      <figcaption className="v2-ico__cap">{label}</figcaption>
    </figure>
  );
}

/**
 * Осадки — служебный глиф, а не категория плиты: геометрия в `app/icons.ts`
 * (`PRECIP_PATHS`), второго набора в языке нет. Язык штриха — как у `SearchIcon`
 * в search-v2.tsx (fill none, stroke 2, квадратные стыки); капля — силуэт,
 * поэтому у неё заливка тоже `currentColor`.
 */
export function V2PrecipGlyph({
  name,
  size = 18,
}: {
  name: PrecipIconKey;
  size?: number;
}) {
  const filled = name === "drop";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
      focusable="false"
      style={{ display: "block" }}
    >
      <path d={PRECIP_PATHS[name]} fill={filled ? "currentColor" : "none"} />
    </svg>
  );
}
