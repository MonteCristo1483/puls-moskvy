"use client";

// ── P3.1b · /v2/app · ПОИСК ────────────────────────────────────────────────
//
// Язык структуры A: квадрат-иконка 44×44 справа сверху; в фокусе он
// разворачивается в поле 44 px и не больше трёх подсказок по 44 px.
// Логика подсказок — `search-core.ts` (копия v1). Данные — настоящий индекс
// домов, который грузит движок (`loadSearchIndexRef`), а выбор открывает
// карточку тем же путём, что клик по дому (`selectRef`).

import { useEffect, useMemo, useRef, useState } from "react";
import { SERVICE_PATHS } from "../../icons";
import type { SearchItem } from "../../search-box";
import { MAX_RESULTS, searchAddresses } from "./search-core";

/**
 * Лупа: геометрия — из `app/icons.ts` (D2: inline-путей иконок в других
 * файлах быть не должно). Обёртка своя, потому что языку v2 нужны жёсткие
 * срезы штриха, а не `stroke-linecap: round` служебного v1-компонента.
 */
function SearchIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <path d={SERVICE_PATHS.search} />
    </svg>
  );
}

export default function SearchV2({
  items,
  onSelect,
  onSearch,
}: {
  items: SearchItem[];
  onSelect: (id: number) => void;
  onSearch: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const results = useMemo(
    () => searchAddresses(items, query, MAX_RESULTS),
    [items, query],
  );

  // Открытие: индекс грузим лениво — первый фокус стоит одного запроса.
  const openField = () => {
    onSearch();
    setOpen(true);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  };

  const closeField = () => {
    setOpen(false);
    setQuery("");
  };

  const choose = (id: number) => {
    onSelect(id);
    closeField();
  };

  // Escape и тап мимо: поле закрывается, фокус возвращается на иконку.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeField();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      closeField();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open]);

  return (
    <div className="v2app-search" ref={rootRef} data-v2-search="1">
      {!open && (
        <button
          type="button"
          className="v2app-search__toggle"
          data-v2-search-toggle="1"
          aria-label="Поиск дома по адресу"
          aria-expanded={false}
          title="Найти дом по адресу"
          onClick={openField}
        >
          <SearchIcon />
        </button>
      )}

      {open && (
        <div className="v2app-search__panel" data-v2-search-panel="1">
          <div className="v2app-search__field">
            <SearchIcon />
            <input
              ref={inputRef}
              data-v2-search-input="1"
              value={query}
              onChange={(event) => {
                onSearch();
                setQuery(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && results[0]) {
                  event.preventDefault();
                  choose(results[0].id);
                }
              }}
              placeholder="Адрес дома — улица, номер"
              aria-label="Поиск дома по адресу"
              autoComplete="off"
              inputMode="search"
              className="v2app-search__input"
            />
            <button
              type="button"
              className="v2app-search__clear"
              aria-label="Закрыть поиск"
              onClick={closeField}
            >
              ×
            </button>
          </div>

          {query.trim().length >= 2 && (
            <div className="v2app-search__list" data-v2-suggestions="1">
              {results.length === 0 ? (
                <p className="v2app-search__empty" data-v2-suggestion="empty">
                  Ничего не найдено · попробуйте «Пресненская 12»
                </p>
              ) : (
                results.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="v2app-search__item"
                    data-v2-suggestion={item.id}
                    onClick={() => choose(item.id)}
                  >
                    <span className="v2app-search__address">{item.address}</span>
                    <span className="v2app-search__index">
                      {item.index === null ? "—" : item.index.toFixed(1)}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
