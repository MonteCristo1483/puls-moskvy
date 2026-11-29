"use client";

// ── P3.6b · /v2/app · HUD ЗАМЕРА FPS НА ЭКРАНЕ ─────────────────────────────
//
// Единственное число, которое проект не может снять сам: fps на телефоне
// владельца (docs/STATE.md §5). Поэтому `?perf=1` показывает fps и p95 прямо в
// служебной полосе 40 px: владелец открывает адрес, зумит 15↔17 и читает.
//
// Методика — точная копия приёмки `e2e/v2-ink.spec.ts` (перф): прогрев 400 мс
// отбрасывается, окно 2,5 с, p95 = sorted[floor(0.95·n)], fps = кадры / время.
// Иначе числа HUD нельзя сравнивать с числами e2e и с порогом 30 fps.
//
// Почему так, а не «просто rAF на всё время»:
//   · окно начинается на `movestart` и закрывается на 2,5 с или `moveend` —
//     иначе на простое владелец снимет 60 fps «ни о чём» (карта не рисуется);
//   · второй rAF-цикл живёт в том же кадре, что и рендер карты, и сам входит в
//     измеряемое время — поэтому в кадре нет ни одного setState, только refs и
//     запись в textContent не чаще 4 Гц;
//   · при выключенном флаге не создаётся ни узел, ни листенер, ни rAF.
import { useEffect, useRef, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";

/** Прогрев окна: первые кадры после смены камеры не считаем. */
const WARMUP_MS = 400;
/** Окно замера — как в e2e. */
const WINDOW_MS = 2_500;
/**
 * Меньше 6 кадров — это не замер, а случайное касание. Порог 10 не годится:
 * на слабом телефоне и на CI-растере (без GPU) окно 2,5 с даёт 5–9 кадров,
 * и HUD навсегда оставался в «measuring» — именно так упал деплой 29.11.
 */
const MIN_FRAMES = 6;

type Numbers = { fps: number; p95: number; worst: number; frames: number };

/** SSR-safe флаг: статический экспорт, поэтому без useSearchParams. */
export function usePerfFlag(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    setOn(new URLSearchParams(window.location.search).get("perf") === "1");
  }, []);
  return on;
}

const fmt = (value: number): string => value.toFixed(1).replace(".", ",");

export default function PerfHudV2() {
  const [state, setState] = useState<"idle" | "measuring" | "done">("idle");
  const lineRef = useRef<HTMLSpanElement | null>(null);
  const noteRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    let map: MapLibreMap | null = null;
    let raf = 0;
    let lastFrame = 0;
    let startedAt = 0;
    let measuring = false;
    let deltas: number[] = [];
    let pending: number | null = null;
    /** Последние измеренные числа: отложенная запись берёт их, а не устаревшие. */
    let latest: { numbers: Numbers | null; frames: number } = { numbers: null, frames: 0 };

    const paint = (numbers: Numbers | null, frames: number): void => {
      const line = lineRef.current;
      const note = noteRef.current;
      if (!line || !note) return;
      if (!numbers) {
        line.textContent = "— · зуми 15↔17 или пан";
        note.textContent = `кадров ${frames}`;
        return;
      }
      // Две короткие строки: на 390 px полоса 40 px одна длинная строка
      // «fps · худший · p95 · кадров» обрезалась справа (P3.6d).
      line.textContent = `fps ${fmt(numbers.fps)} · p95 ${fmt(numbers.p95)} мс`;
      note.textContent = `худший ${Math.round(numbers.worst)} мс · кадров ${numbers.frames}`;
    };

    /**
     * Запись в DOM не чаще 4 Гц: re-render в кадре уронил бы fps.
     *
     * Отложенная запись печатает ПОСЛЕДНИЕ числа, а не те, что были на момент
     * вызова: иначе финальный замер терялся, если в очереди уже стояла запись
     * от `begin()` — HUD переходил в «done» со старым текстом «—» (баг поймал
     * e2e 29.11, на телефоне срабатывало случайно).
     */
    const flush = (numbers: Numbers | null, frames: number): void => {
      latest = { numbers, frames };
      if (pending !== null) return;
      pending = window.setTimeout(() => {
        pending = null;
        paint(latest.numbers, latest.frames);
      }, 250);
    };

    /**
     * Финальный замер печатаем сразу, без задержки: это разовая запись вне
     * кадра, а с отложенной печатью HUD на 250 мс показывал «done» со старым
     * текстом «—» (баг ловил e2e 29.11).
     */
    const paintNow = (numbers: Numbers | null, frames: number): void => {
      latest = { numbers, frames };
      if (pending !== null) {
        window.clearTimeout(pending);
        pending = null;
      }
      paint(numbers, frames);
    };

    const finish = (): void => {
      measuring = false;
      window.cancelAnimationFrame(raf);
      const list = deltas;
      deltas = [];
      if (list.length < MIN_FRAMES) {
        setState("idle");
        paintNow(null, list.length);
        return;
      }
      const sorted = [...list].sort((a, b) => a - b);
      const at = (p: number): number =>
        sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))];
      const elapsed = performance.now() - startedAt - WARMUP_MS;
      const numbers: Numbers = {
        fps: (list.length / Math.max(1, elapsed)) * 1000,
        p95: at(0.95),
        worst: at(1),
        frames: list.length,
      };
      setState("done");
      paintNow(numbers, numbers.frames);
    };

    const tick = (time: number): void => {
      if (!measuring) return;
      if (lastFrame) {
        // Прогрев отбрасываем ровно так же, как приёмка.
        if (time - startedAt >= WARMUP_MS) deltas.push(time - lastFrame);
      }
      lastFrame = time;
      if (time - startedAt >= WARMUP_MS + WINDOW_MS) {
        finish();
        return;
      }
      raf = window.requestAnimationFrame(tick);
    };

    const begin = (): void => {
      if (measuring) window.cancelAnimationFrame(raf);
      measuring = true;
      deltas = [];
      lastFrame = 0;
      startedAt = performance.now();
      setState("measuring");
      flush(null, 0);
      raf = window.requestAnimationFrame(tick);
    };

    const onMoveEnd = (): void => {
      // Окно закрываем и по жесту: короткий пинч даёт меньше 2,5 с кадров.
      if (measuring && performance.now() - startedAt >= WARMUP_MS) finish();
    };

    const attach = (instance: MapLibreMap): void => {
      map = instance;
      instance.on("movestart", begin);
      instance.on("moveend", onMoveEnd);
    };

    // Карта создаётся движком асинхронно и живёт в window.__map.
    const finder = window.setInterval(() => {
      const instance = (window as unknown as { __map?: MapLibreMap }).__map;
      if (!instance || map) return;
      window.clearInterval(finder);
      attach(instance);
    }, 200);
    const instance = (window as unknown as { __map?: MapLibreMap }).__map;
    if (instance) {
      window.clearInterval(finder);
      attach(instance);
    }

    return () => {
      window.clearInterval(finder);
      window.cancelAnimationFrame(raf);
      if (pending !== null) window.clearTimeout(pending);
      map?.off("movestart", begin);
      map?.off("moveend", onMoveEnd);
    };
  }, []);

  return (
    <span className="v2app-perf" data-v2-perf-hud="1" data-v2-perf-state={state}>
      <span className="v2app-perf__line" ref={lineRef}>
        — · зуми 15↔17 или пан
      </span>
      <span className="v2app-perf__note" ref={noteRef}>
        кадров 0
      </span>
    </span>
  );
}
