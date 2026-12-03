// Замер стадий загрузки слоя «Стройки и работы» — только диагностика.
//
// Включается флагом `?worksperf=1` или `localStorage.worksperf=1`. По умолчанию
// выключен полностью: нет ни PerformanceObserver, ни меток времени, ни записей
// в `window` — путь загрузки остаётся побайтно прежним.
//
// Что измеряем (одна запись на загрузку страницы, `window.__worksPerf`):
//   · fetchMs       — от старта запроса до ответа (заголовки; тело читает json);
//   · jsonParseMs   — `response.json()`: чтение тела + JSON.parse;
//   · parseMs       — `parseWorks` (разворачивание GeometryCollection);
//   · buildMs       — синхронное построение: 3D `build()`, 2D `setData()`;
//   · totalMs       — от старта до готовности слоя (3D: после build, 2D: после
//                     `map.isSourceLoaded("works")`);
//   · maxLongTaskMs / longTasksOver50 — long task'и главного потока, observer
//                     подписан ДО старта загрузки и снят по готовности.
//
// Записи складываются в `window.__worksPerf` и печатаются `console.info`.
import type { Map as MapLibreMap, MapSourceDataEvent } from "maplibre-gl";

export type WorksPerfMode = "2d" | "3d";

export type WorksPerfStage =
  | "fetchMs"
  | "jsonParseMs"
  | "parseMs"
  | "buildMs";

export type WorksPerfRecord = {
  mode: WorksPerfMode | null;
  fetchMs: number | null;
  jsonParseMs: number | null;
  parseMs: number | null;
  buildMs: number | null;
  totalMs: number | null;
  /** Самый длинный long task (≥50 мс) на главном потоке за окно замера. */
  maxLongTaskMs: number;
  /** Сколько long task'ов было дольше 50 мс. */
  longTasksOver50: number;
  /** Длительности long task'ов, по убыванию (для разбора вклада). */
  longTasks: number[];
  /** Сколько фич попало в слой — для сверки полноты данных. */
  features: number | null;
  /** Поддержка PerformanceObserver longtask в этом браузере. */
  longTaskSupported: boolean;
};

declare global {
  interface Window {
    __worksPerf?: WorksPerfRecord[];
  }
}

let enabled: boolean | null = null;

/** Флаг замера читается один раз на страницу. */
export function worksPerfEnabled(): boolean {
  if (enabled !== null) return enabled;
  if (typeof window === "undefined") {
    enabled = false;
    return enabled;
  }
  let on = false;
  try {
    on = new URLSearchParams(window.location.search).get("worksperf") === "1";
    if (!on) on = window.localStorage.getItem("worksperf") === "1";
  } catch {
    on = false;
  }
  enabled = on;
  return enabled;
}

let startedAt: number | null = null;
let mode: WorksPerfMode | null = null;
let finished = false;
let observer: PerformanceObserver | null = null;
let longDurations: number[] = [];
let longTaskSupported = true;

const stages: Record<WorksPerfStage, number | null> = {
  fetchMs: null,
  jsonParseMs: null,
  parseMs: null,
  buildMs: null,
};

const round = (ms: number): number => Math.round(ms * 10) / 10;

/**
 * Начать замер. Зовётся в самом начале `loadWorks()` — до `fetch`, чтобы
 * observer успел увидеть long task'и загрузки, а не только её хвост.
 */
export function worksPerfBegin(): void {
  if (!worksPerfEnabled() || startedAt !== null) return;
  startedAt = performance.now();
  longDurations = [];
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        // buffered:true отдаёт и long task'и до старта — отбрасываем их.
        if (startedAt !== null && entry.startTime + 1 < startedAt) continue;
        longDurations.push(entry.duration);
      }
    });
    observer.observe({ type: "longtask", buffered: true });
  } catch {
    // Браузер без longtask (Safari) — числа останутся нулевыми, замер идёт.
    longTaskSupported = false;
    observer = null;
  }
}

/** Режим слоя: 3D выставляет до старта `loadWorks()`, 2D — по умолчанию. */
export function worksPerfSetMode(next: WorksPerfMode): void {
  if (!worksPerfEnabled()) return;
  mode = next;
}

export function worksPerfMark(stage: WorksPerfStage, ms: number): void {
  if (!worksPerfEnabled()) return;
  stages[stage] = round(ms);
}

/** Синхронный замер стадии: когда флаг выключен — вызов ровно один. */
export function worksPerfMeasure<T>(stage: WorksPerfStage, task: () => T): T {
  if (!worksPerfEnabled()) return task();
  const start = performance.now();
  const value = task();
  worksPerfMark(stage, performance.now() - start);
  return value;
}

/** Замер стадии, которая заканчивается промисом (`response.json()`). */
export function worksPerfMeasureAsync<T>(
  stage: WorksPerfStage,
  task: () => Promise<T>,
): Promise<T> {
  if (!worksPerfEnabled()) return task();
  const start = performance.now();
  return task().then((value) => {
    worksPerfMark(stage, performance.now() - start);
    return value;
  });
}

/**
 * Завершить замер. `totalMs` снимается сразу, а запись публикуется следующим
 * тиком (100 мс): observer присылает long task'и уже после окончания задачи —
 * иначе самый тяжёлый из них (`build`) в запись не попал бы.
 */
export function worksPerfFinish(options: { features?: number } = {}): void {
  if (!worksPerfEnabled() || startedAt === null || finished) return;
  finished = true;
  const totalMs = round(performance.now() - startedAt);
  const modeAtFinish = mode;

  const finalize = (): void => {
    if (observer) {
      try {
        // Записи, ещё не доставленные колбэком (включая только что завершённую
        // задачу с build), забираем синхронно.
        for (const entry of observer.takeRecords()) {
          if (startedAt !== null && entry.startTime + 1 < startedAt) continue;
          longDurations.push(entry.duration);
        }
      } catch {
        // Без takeRecords останутся доставленные колбэком записи.
      }
      observer.disconnect();
      observer = null;
    }
    const sorted = [...longDurations].sort((a, b) => b - a);
    const record: WorksPerfRecord = {
      mode: modeAtFinish,
      fetchMs: stages.fetchMs,
      jsonParseMs: stages.jsonParseMs,
      parseMs: stages.parseMs,
      buildMs: stages.buildMs,
      totalMs,
      maxLongTaskMs: sorted.length ? round(sorted[0]) : 0,
      longTasksOver50: sorted.filter((ms) => ms > 50).length,
      longTasks: sorted.slice(0, 8).map(round),
      features: options.features ?? null,
      longTaskSupported,
    };
    window.__worksPerf ??= [];
    window.__worksPerf.push(record);
    console.info("[worksperf]", record);
  };

  window.setTimeout(finalize, 100);
}

/**
 * 2D-готовность: ждём, пока MapLibre разберёт источник `works` (парсинг идёт
 * в воркере, поэтому главный поток меряется отдельно от `setData`).
 */
export function worksPerfFinishWhenSourceLoaded(
  map: MapLibreMap,
  sourceId: string,
  features: number,
): void {
  if (!worksPerfEnabled()) return;
  const done = (): void => worksPerfFinish({ features });
  if (map.isSourceLoaded(sourceId)) {
    done();
    return;
  }
  const handler = (event: MapSourceDataEvent): void => {
    if (event.sourceId !== sourceId) return;
    if (!map.isSourceLoaded(sourceId)) return;
    map.off("sourcedata", handler);
    done();
  };
  map.on("sourcedata", handler);
}
