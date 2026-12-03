/**
 * `?work=` в 3D: deep link объекта работ должен вести камеру, а не только
 * открывать карточку. В 2D это делает `work-card.tsx` (jumpTo, zoom 15.5);
 * в 3D карты нет и `getMap()` = null, поэтому фокус живёт здесь и говорит
 * со сценой её же контрактом `setView([x, z], heightM)`.
 *
 * Новый код — модулем, а не в `scene3d.ts`: сцена про работы ничего не знает,
 * ей передают готовый центр в метрах.
 */
import type { Scene3dHandle } from "./scene3d";
import { metersAt } from "./projection";
import { clearWorkFocus, loadWorks, workCentroid } from "../layers/works-store";

/**
 * Эквивалент зума 15.5 (как у 2D-фокуса) в метрах высоты кадра сцены.
 *
 * MapLibre считает по 512-пиксельному тайлу:
 * `40075016.686 · cos(lat) / (512 · 2^zoom)` = 0,95 м/пиксель на широте
 * ORIGIN (55.79) при z=15.5. Телефонный кадр продукта 390×844 даёт по
 * вертикали 844 · 0,95 ≈ 800 м — это и передаём (`view.height` — вертикальный
 * размер ортокадра, см. `applyCamera` в scene3d.ts). Утверждённый кадр Фазы 0
 * (760 м) тому же масштабу соответствует с точностью ~5 %.
 */
export const WORK_FOCUS_HEIGHT_M = 800;

export type WorkFocusScene = Pick<Scene3dHandle, "setView">;

/**
 * Поставить камеру 3D-сцены на объект работ по `global_id`.
 *
 * Данные — общий стор (`loadWorks`, один запрос на страницу), центр —
 * `workCentroid` (среднее вершин геометрии: точка, линия, полигон).
 * `true` — камера поставлена. Любая ошибка (нет файла, нет объекта, нет
 * геометрии, сцена умерла) — тихо `false`, карточка не падает.
 */
export async function focusWorkInScene3d(
  scene: WorkFocusScene,
  workId: string,
): Promise<boolean> {
  try {
    const data = await loadWorks();
    const feature = data?.byId[workId];
    if (!feature) return false;
    const center = workCentroid(feature);
    if (!center) return false;
    const [x, z] = metersAt(center[0], center[1]);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    scene.setView([x, z], WORK_FOCUS_HEIGHT_M);
    // Камера отработала: снимаем запрос фокуса, чтобы 2D-эффект карточки
    // (в 3D он поллит `getMap()` вхолостую) не ждал свои 10 с.
    clearWorkFocus();
    return true;
  } catch {
    return false;
  }
}
