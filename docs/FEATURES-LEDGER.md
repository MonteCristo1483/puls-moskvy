# FEATURES-LEDGER — перенос фич из 2D (MapLibre) в 3D

Правила: (1) фича считается перенесённой, когда реализована в 3D, имеет e2e в 3D и старая реализация помечена здесь; (2) термин «V1» в этом файле не используется — вместо него «2D (MapLibre)» и «архив»; (3) ссылки — на файлы `web/`, номера строк на 03.12.2026, e2e-колонка показывает только 3D-покрытие.

| фича | где в 2D (MapLibre) | где в 3D | статус | тест |
|---|---|---|---|---|
| тема день/ночь | `web/app/map.tsx` — тема 2D по высоте Солнца | `web/app/v2/app/session.ts:415-418` → `web/app/v3d/scene3d.ts:1578-1629` (`applyTimeOfDay`), работает от слайдера времени | ЕСТЬ | `v2-scene3d-time.spec.ts` |
| тени | `web/app/layers/shadows.tsx`, `web/app/shadows-layer.tsx` | `web/app/v3d/scene3d.ts:1506-1522` (`setShadowMode`), `:1683` (порог LOD), `:2730-2738` (ключ `shadows` в `applyLayerVisibility`); чип управляет, дефолт off | ЕСТЬ | 3D-e2e нет; 2D — `shadows.spec.ts`, кадры `web/shots/shadows-chip-3d-{off,on}.png` |
| слои и порядок | `web/app/layers-panel.tsx` | `web/app/v2/app/layers-v2.tsx:91-116` | ЕСТЬ | `v2-scene3d-works.spec.ts` |
| таймлайн | `web/app/timeline.tsx` | `web/app/v2/app/timeline-v2.tsx:35-215` | ЕСТЬ | `v2-scene3d-time.spec.ts` |
| погода | `web/app/weather-layer.tsx` | `web/app/v2/app/telemetry-v2.tsx:161-203` | ЕСТЬ | `v2-telemetry-panel.spec.ts` (панель); 3D-e2e нет |
| работы | `web/app/layers/works.tsx` | `web/app/v2/app/layers-v2.tsx:99-105`, `web/app/v3d/works-layer.ts` | ЕСТЬ | `v2-scene3d-works.spec.ts` |
| «рядом» | `web/app/building-sheet.tsx` | `web/app/v2/app/building-card-v2.tsx:148-171` | ЕСТЬ | `s8-nearby.spec.ts` (2D); 3D-e2e нет |
| POI-плашки | `web/app/map/poi.ts:125-136` (`POI_LAYER_DEFS`), плашка `:13-26` | `web/app/v3d/poi-labels.ts` — пиктограммы из общего `web/app/icons.ts`, 22×22, кислота + кольцо 1 px | есть, включено по умолчанию (`?plates=0` выключает) | 3D-e2e нет |
| атмосфера/осадки | `web/app/weather-layer.tsx`, `atmosphere.spec.ts` | только `?sky=`, `web/app/v2/app/sky-v2.tsx:64-89` | ЧАСТИЧНО | 3D-e2e нет |
| контрол атрибуции | статичный текст в хроме, `web/app/v2/app/AppScreen.tsx:127-129` | — | НЕТ | `s10-attribution.spec.ts` (2D) |
| индикатор свежести | `web/app/v2/app/telemetry-v2.tsx:196-203` (общий хром) | тот же хром; отдельного 3D-индикатора нет | ЧАСТИЧНО | `s9-freshness.spec.ts` (2D) |
