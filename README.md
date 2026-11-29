# Пульс Москвы

Интерактивный слепок Москвы: что происходит в городе сейчас — погода и ветер, работы и стройки, дома, «что рядом». Без бэкенда, цена $0/мес.

Живой сайт: <https://montecristo1483.github.io/puls-moskvy/> (в подпапке `/puls-moskvy`, статический экспорт).

## Что сейчас в работе

- **v1** — корень сайта, **заморожен** тегом `v1-frozen`, 132+ e2e. Не трогаем до P5.
- **v2** — новый язык «индустриальная печатная маркировка», этап **P3: 3D-макет города**.
  - `/v2/` — плита стиля (утверждена владельцем).
  - `/v2/map/` — прототип карты (чертёжная подложка, тёмный чром).
  - `/v2/app/` — **боевой каркас A** на настоящем движке (незалинкован, `noindex`): палитра v2, объём с z12,5, ink-контуры, силуэт, лист и плита за флагами.

## Стек

Next.js 16 (static export) · MapLibre GL 6.x + PMTiles · React 19 · Tailwind 4 · Playwright (e2e). Данные: OSM→PostGIS→tippecanoe (Python-пайплайн), `data.mos.ru` через GitHub Actions cron, Open-Meteo из браузера.

## Быстрый старт

```powershell
cd web
npm ci
npm run dev          # локальная разработка
npx tsc --noEmit     # типы
npm run build        # статический экспорт в web/dist
npm run e2e          # полный e2e (сам поднимает сервер; НЕ через npx playwright test)
```

## Карта репозитория

| Путь | Что там |
|---|---|
| `web/` | приложение: `app/` (страницы, `map/` — движок, `layers/` — контракт слоёв, `atmosphere/`), `e2e/` — Playwright-спеки, `public/data` — тайлы (untracked, 36 МБ из Release) |
| `pipeline/` | Python: OSM → PostGIS → скоринг → экспорт → tippecanoe |
| `config/` | `scoring.json` — индекс по 7 факторам |
| `design/` | референсы: `refs3d/` — 16 кадров владельца (ТЗ на вид), `p1-a/` — выбранная структура первого экрана |
| `docs/` | вся правда проекта (см. ниже) |

## Где правда (читать в этом порядке)

1. **[AGENTS.md](AGENTS.md)** — правила работы агентов, проверки, токен-дисциплина, ловушки среды.
2. **[docs/STATE.md](docs/STATE.md)** — состояние на сейчас, **с числами**: что работает, что нет, какие флаги, какие дефекты.
3. **[docs/NEXT.md](docs/NEXT.md)** — что делать дальше, по шагам, с критериями приёмки.
4. **[docs/3D-MODEL-SPEC.md](docs/3D-MODEL-SPEC.md)** — анатомия 16 рендеров, что достижимо в MapLibre, LOD, капы.
5. **[docs/PRODUCT.md](docs/PRODUCT.md)** — зачем продукт, 8 принципов дизайна.
6. **[docs/DECISIONS.md](docs/DECISIONS.md)** — журнал решений (только последние; история — `DECISIONS-ARCHIVE.md`).
7. **[docs/RUNBOOK.md](docs/RUNBOOK.md)** — проверка за 5 команд и типовые поломки.

Для новой сессии: **[docs/HANDOFF-SESSION.md](docs/HANDOFF-SESSION.md)** — готовый стартовый промт.

## Данные города (важно для локальных прогонов)

`web/public/data/` в git **не попадает** (634 МБ: `districts/` 479, `routes/` 68,6, `isochrones/` 30,9, PMTiles 53,7). Без них карта локально пустая, а e2e падает «не по коду» (см. `RUNBOOK.md`). Взять снапшот:

```powershell
curl.exe -L -o data.zip "https://github.com/MonteCristo1483/karta-okruzheniya/releases/download/data/data.zip"
Expand-Archive data.zip -DestinationPath web/public/data -Force
```

На CI/деплое эти данные качает workflow `Deploy` (Release `data`), руками ничего не нужно.

## Правила в одну строку

Только ветка + PR от свежего `origin/main`; после блока — `tsc` + `build` + `e2e` зелёные и обновлённые `docs/STATE.md`/`docs/DECISIONS.md`; приёмка только числами; дизайн выбирает владелец по скриншотам, техника — на агенте.
