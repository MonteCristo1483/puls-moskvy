/**
 * Мир сцены (метры) → CSS px кадра. Один помощник на все DOM-выноски: старые
 * подписи (`ANNOTATIONS`) и плашки POI проецируются одинаково, иначе точки
 * расходятся на пиксель-другой при зуме.
 *
 * Возвращает `null`, когда точка вне кадра: плашка, приколотая к краю, врёт
 * про то, куда указывает.
 */
import * as THREE from "three";

const tmp = new THREE.Vector3();

export function projectToScreen(
  camera: THREE.Camera,
  width: number,
  height: number,
  x: number,
  y: number,
  z: number,
): [number, number] | null {
  tmp.set(x, y, z).project(camera);
  if (tmp.x < -1 || tmp.x > 1 || tmp.y < -1 || tmp.y > 1) return null;
  return [(tmp.x * 0.5 + 0.5) * width, (-tmp.y * 0.5 + 0.5) * height];
}
