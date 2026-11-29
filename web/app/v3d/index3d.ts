/**
 * Компактный индекс домов для 3D-режима (`/v2/app/?scene=3d`).
 *
 * В 3D движок MapLibre не создаётся, поэтому `setSearchItems`/`loadSearchIndexRef`
 * некому заполнить: сцена знает только дома загруженных тайлов и их свойства
 * без `is_home`. Здесь лежит ровно тот же источник, что у 2D-подсказок —
 * `data/index.json.gz` (ids/lon/lat/addr), — и грузится он лениво: первый
 * фокус поиска, deep link `?building=` или первая карточка.
 *
 * Почему не берём `ensureSearchIndex` из движка: он живёт внутри `mountMap`,
 * которого в 3D нет. Хелперы загрузки (`fetchGzipJson`, `INDEX_URL`,
 * `CompactSearchIndex`) импортируются из `map/tiles.ts`: там нет maplibre
 * (только pmtiles и типы), так что в чанк v3d лишнего не приезжает.
 */

import type { SearchItem } from "../search-box";
import {
  INDEX_URL,
  fetchGzipJson,
  type CompactSearchIndex,
} from "../map/tiles";

/** Центр дома из индекса, метры сцены не нужны — только градусы. */
export type Index3dCenter = [number, number];

let rawIndex: CompactSearchIndex | null = null;
let pending: Promise<CompactSearchIndex> | null = null;

/** Кэш координат: id → [lon, lat] (основное, что нужно камере). */
const centers = new Map<number, Index3dCenter>();
/** Адреса из индекса: запасной источник для карточки, если в тайле пусто. */
const addresses = new Map<number, string>();
/** Те же подсказки, что в 2D (`SearchItem`, index/year — null, как в движке). */
let items: SearchItem[] = [];

/** Индекс уже разобран и лежит в памяти. */
export function isIndex3dLoaded(): boolean {
  return rawIndex !== null;
}

/** Подсказки поиска: ровно тот список, что движок отдаёт в 2D. */
export function index3dItems(): SearchItem[] {
  return items;
}

/** Координаты дома по id; null — дома в индексе нет. */
export function index3dCenter(id: number): Index3dCenter | null {
  return centers.get(id) ?? null;
}

/** Адрес дома по id из индекса; null — нет адреса/дома. */
export function index3dAddress(id: number): string | null {
  return addresses.get(id) ?? null;
}

/** Дом есть в компактном индексе (жилой дом с индексом окружения). */
export function hasIndex3dEntry(id: number): boolean {
  return centers.has(id);
}

/**
 * Ленивая загрузка и разбор индекса. Промис кэшируется: параллельные вызовы
 * (поиск + deep link) дают один запрос; ошибка кэш не засоряет — повтор можно.
 * Проверки те же, что у движка: иначе «пустой» файл дал бы пустой поиск.
 */
export function ensureIndex3d(): Promise<CompactSearchIndex> {
  if (rawIndex) return Promise.resolve(rawIndex);
  if (pending) return pending;
  pending = (async () => {
    const index = await fetchGzipJson<CompactSearchIndex>(INDEX_URL);
    const lengths = [
      index.ids?.length,
      index.lon?.length,
      index.lat?.length,
      index.addr?.length,
    ];
    if (
      index.v !== 1 ||
      lengths.some((length) => !Number.isInteger(length)) ||
      new Set(lengths).size !== 1 ||
      index.ids.length === 0
    ) {
      throw new Error("Компактный индекс пуст или повреждён");
    }

    const nextItems: SearchItem[] = [];
    for (let i = 0; i < index.ids.length; i++) {
      const id = index.ids[i];
      const center: Index3dCenter = [index.lon[i], index.lat[i]];
      centers.set(id, center);
      const address = index.addr[i] ?? null;
      if (address === null) continue;
      addresses.set(id, address);
      nextItems.push({ id, address, index: null, year: null });
    }

    rawIndex = index;
    items = nextItems;
    return index;
  })().catch((error) => {
    pending = null;
    throw error;
  });
  return pending;
}
