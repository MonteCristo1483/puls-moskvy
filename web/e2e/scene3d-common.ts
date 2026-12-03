import { expect, type Page } from "@playwright/test";

// Общие типы и ожидание 3D-сцены для спеков `/v2/app/?scene=3d`.
// Существующий `v2-scene3d.spec.ts` не меняется: его `waitForScene` — тот же
// код, скопированный сюда (спека живёт с 2026 года, трогать её запрещено).

/** Продуктовый адрес сцены (без HUD). */
export const SCENE_URL = "v2/app/?scene=3d";

/** Ручек сцены `window.__v2Scene3d` — то, что отдаёт `mountScene3d`. */
export type SceneHit = {
  id: number;
  address: string | null;
  index: number | null;
  year: number | null;
  isHome: boolean | null;
};

export type Scene3dWin = {
  __v2Scene3d?: {
    ready: boolean;
    error?: string;
    waitForStream: (timeoutMs?: number) => Promise<void>;
    pick: (x: number, y: number) => SceneHit | null;
    building: (id: number) => SceneHit | null;
    focusBuilding: (id: number, coords: [number, number]) => Promise<SceneHit | null>;
    currentView: () => { cx: number; cz: number; height: number };
    setView: (center: [number, number] | null, heightM?: number | null) => void;
    snapshot: () => Record<string, number | boolean>;
    tileTimings: () => Record<string, number>;
  };
  __map?: unknown;
};

/** Выбранный дом сцены: id и вариант подсветки (`?sel=`). */
export type SceneSelection = { id: number | null; mode: string };

/** Вид камеры с флагом конца перелёта — только блок выбора. */
export type SceneSelectView = {
  cx: number;
  cz: number;
  height: number;
  settled: boolean;
};

/**
 * Ручка сцены, расширенная блоком выбора: `selection()` и `settled` в
 * `currentView()`. Старый `Scene3dWin` не меняется — существующие спеки
 * продолжают описывать только то, что было.
 */
export type Scene3dSelectWin = {
  __v2Scene3d?: {
    ready: boolean;
    error?: string;
    waitForStream: (timeoutMs?: number) => Promise<void>;
    pick: (x: number, y: number) => SceneHit | null;
    building: (id: number) => SceneHit | null;
    focusBuilding: (id: number, coords: [number, number]) => Promise<SceneHit | null>;
    currentView: () => SceneSelectView;
    setView: (center: [number, number] | null, heightM?: number | null) => void;
    selection: () => SceneSelection;
    selectBuilding: (id: number | null) => void;
    snapshot: () => Record<string, number | boolean>;
    tileTimings: () => Record<string, number>;
  };
  __map?: unknown;
};

/** Ждём сцену и полный поток тайлов: дальше кадр спокойный. */
export async function waitForScene(page: Page): Promise<void> {
  await waitForSceneReady(page);
  await page.evaluate(
    () => (window as unknown as Scene3dWin).__v2Scene3d?.waitForStream(120_000),
  );
  await page.waitForFunction(
    () => {
      const scene = (window as unknown as Scene3dWin).__v2Scene3d;
      if (!scene) return false;
      const stats = scene.snapshot();
      return Number(stats.buildings) > 0 && Number(stats.tiles) > 0;
    },
    { timeout: 60_000 },
  );
}

/**
 * Дождаться только ручки сцены (`ready`/`error`), без потока тайлов. Нужен
 * проверкам контракта (`layers`, `setLayers`) и deep link: им важна сцена,
 * а не загруженный кадр, и лишние 15–20 с ожидания тайлов не нужны.
 */
export async function waitForSceneReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const scene = (window as unknown as Scene3dWin).__v2Scene3d;
      return Boolean(scene && (scene.ready || scene.error));
    },
    { timeout: 90_000 },
  );
  const error = await page.evaluate(
    () => (window as unknown as Scene3dWin).__v2Scene3d?.error ?? null,
  );
  expect(error, "сцена не поднялась").toBeNull();
}

/** MapLibre в 3D-режиме не создаётся вовсе. */
export const hasMapLibre = (page: Page): Promise<boolean> =>
  page.evaluate(() => Boolean((window as unknown as Scene3dWin).__map));

/**
 * Дождаться конца перелёта камеры: `currentView().settled` — контракт сцены.
 * Сон по таймеру тут не годится: тест обязан мерить анимацию, а не ждать её.
 */
export async function waitForSettled(page: Page, timeoutMs = 15_000): Promise<void> {
  await page.waitForFunction(
    () => {
      const view = (window as unknown as Scene3dSelectWin).__v2Scene3d?.currentView();
      return Boolean(view && view.settled === true);
    },
    { timeout: timeoutMs },
  );
}
