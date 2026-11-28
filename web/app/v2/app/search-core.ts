// Нормализация и скоринг адресов — КОПИЯ логики v1 `app/search-box.tsx`
// (v1 = "search" в `address`, токены через «и», ё→е, вес индекса).
// Отдельный модуль, чтобы v2-поле поиска не тянуло в чанк маршрута
// компонент v1 целиком.

import type { SearchItem } from "../../search-box";

/** Короче двух символов не ищем: одна буква даёт весь город. */
export const MIN_QUERY_LENGTH = 2;

/** Сколько подсказок показывает v2-поле (в v1 — восемь). */
export const MAX_RESULTS = 3;

/** «Пресненская 12» → «пресненская 12»: регистр, ё и пунктуация не значат. */
export function normalizeAddress(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9]+/gi, " ")
    .trim();
}

/**
 * Подсказки адресов: сначала совпадение с начала строки, потом совпадение по
 * всем словам, потом дома с индексом окружения. Порядок и формула — из v1:
 * поиск ведёт себя одинаково на обоих экранах.
 */
export function searchAddresses(
  items: readonly SearchItem[],
  query: string,
  limit: number = MAX_RESULTS,
): SearchItem[] {
  const normalized = normalizeAddress(query);
  if (normalized.length < MIN_QUERY_LENGTH) return [];
  const tokens = normalized.split(" ").filter(Boolean);
  const scored: { item: SearchItem; score: number }[] = [];
  for (const item of items) {
    const address = normalizeAddress(item.address);
    if (!tokens.every((token) => address.includes(token))) continue;
    let score = 0;
    if (address.startsWith(normalized)) score += 4;
    if (tokens.every((token) => address.split(" ").includes(token))) score += 2;
    if (item.index !== null) score += item.index / 100;
    scored.push({ item, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.item.address.length - b.item.address.length)
    .slice(0, limit)
    .map((entry) => entry.item);
}
