/**
 * Материалы пробы: заливка (своя ламбертова шейдерка) и контур рёбер.
 *
 * Заливка — ОДИН ShaderMaterial на весь город, поэтому смена LOD — это смена
 * двух uniform'ов, а не пересборка сцены:
 *   uHeightMix — 0 → дома плоские (2D-план), 1 → экструзия по height;
 *   uWindowMix — 0 → плоские цвета, 1 → окна текстурой.
 * Оба едут непрерывно, поэтому переход 2D→3D не «прыгает».
 *
 * Контур — LineSegments2 (толщина в CSS-пикселях, 1 px). В его вершинный шейдер
 * подмешивается тот же uHeightMix: вертикали плавно вытягиваются из нуля
 * вместе со стенами; вырожденные сегменты гасятся защитой от normalize(0).
 */

import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { FLOOR_H, WINDOW_CELL_W } from "./geometry";
import { SUN_BASE_Y, SUN_DIR } from "./terrain";

// CANON.md §II.1: чернила `#0B0B0C`, бумага/поле `#F2F1EC` — те же значения, что
// в 2D (`v2/app/palette-v2.ts`). Раньше: #1A1917 и #F5F2ED — рассинхрон.
export const INK = "#0B0B0C";
export const PAPER = "#F2F1EC";

/**
 * `?look=next`: цвет проёма окна (линейный, до света). Нейтральный #353535 —
 * это L* 22,1 БЕЗ света; сжатый свет 0,35 даёт на кадре 21,4–22,8, то есть
 * целевую «чернильную точку» 20–24 из замера референсов. Не чёрный: на тёмной
 * стене проём не проваливается, а читается той же точкой.
 */
export const WINDOW_CELL_INK = "#353535";

/**
 * Подсветка выбранного дома — кислота продукта (`selectedRoof` из
 * `v2/app/palette-v2.ts`). Один цвет и для контура, и для заливки: владелец
 * читает выбор как «лайм-цель» и в 2D.
 */
// CANON.md §II.1 `#C9E52E` — тот же акцент, что `ACID` в 2D (K-02: один акцент).
export const SELECTION_ACID = "#C9E52E";

/**
 * Свет стен/крыш: константы, при которых кадр утверждён владельцем (Фаза 0).
 * Шейдер нормирует их на высоту Солнца (см. FRAGMENT) — при опорном солнце
 * формула даёт ровно `uAmbient + uSun·N·L`, то есть прежние пиксели.
 */
export const WALL_LIGHT = { sun: 0.55, ambient: 0.82 } as const;

/**
 * Ночное свечение окон: тёплый натриевый свет (линейное значение до sRGB).
 * Включается только `uWindowNight` — днём 0 и кадр не меняется.
 */
export const WINDOW_GLOW = new THREE.Vector3(1.0, 0.72, 0.34).multiplyScalar(0.92);

export type LodUniforms = {
  uHeightMix: { value: number };
  uWindowMix: { value: number };
  /** Текстура окна (белое поле + тёмный проём) и шаг ячейки в UV. */
  uMap: { value: THREE.Texture };
  uWindowScale: { value: THREE.Vector2 };
  /**
   * Масштаб шага окон: 1 — ячейка 2.8×3.0 м как есть; 2 — эффективная ячейка
   * вдвое крупнее (текстура реже), чтобы на телефоне окно читалось ≥4 px.
   * Порог включения считается по ФАКТИЧЕСКОМУ, уже умноженному размеру.
   */
  uWindowStretch: { value: number };
  /** Направление на Солнце (мировое). */
  uSunDir: { value: THREE.Vector3 };
  /** Доля прямого света стен/крыш (дневная = WALL_LIGHT.sun). */
  uSun: { value: number };
  /** Доля неба стен/крыш (дневная = WALL_LIGHT.ambient). */
  uAmbient: { value: number };
  /** sin высоты опорного солнца — база нормировки. */
  uSunBaseY: { value: number };
  /** sin высоты Солнца выбранного часа, ≥0.05. */
  uSunY: { value: number };
  /** Ночь 0…1: ночью ячейка окна светится. */
  uWindowNight: { value: number };
  /** Цвет свечения окна (линейный). */
  uWindowGlow: { value: THREE.Vector3 };
  /**
   * `?look=next`: 0 — проём = цвет стены × ячейка (утверждённый кадр, дефолт),
   * 1 — проём тянется к ink-константе `uWindowInkColor`. Ноль — кадр байт в байт.
   */
  uWindowInk: { value: number };
  /** Цвет проёма-ink (ЛИНЕЙНЫЙ): при опорном свете даёт L* ≈ 22 на пикселе. */
  uWindowInkColor: { value: THREE.Color };
  /**
   * Ночь 0…1 — подъём краски крыши: у палитр с `nightLift` (D/E/F) и у
   * `?look=next` (цвет крыши = эпоха — слой данных). Без флагов остаётся 0:
   * кадр не меняется ни на пиксель.
   */
  uNightMix: { value: number };
  /** Множитель краски крыши ночью, линейный: 0,9 от дневного токена. */
  uNightPaint: { value: number };
};

const VERTEX = /* glsl */ `
attribute vec3 aColor;
attribute float aWindow;

uniform float uHeightMix;

varying vec3 vColor;
varying vec3 vNormal;
varying vec2 vUv;
varying float vWindow;

void main() {
  vec3 p = position;
  p.y *= uHeightMix;
  vColor = aColor;
  // модель без трансформаций: нормали уже мировые
  vNormal = normal;
  vUv = uv;
  vWindow = aWindow;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform vec2 uWindowScale;
uniform float uWindowStretch;
uniform float uWindowMix;
uniform vec3 uSunDir;
uniform float uSun;
uniform float uAmbient;
uniform float uSunBaseY;
uniform float uSunY;
uniform float uWindowNight;
uniform vec3 uWindowGlow;
uniform float uWindowInk;
uniform vec3 uWindowInkColor;
uniform float uNightMix;
uniform float uNightPaint;

varying vec3 vColor;
varying vec3 vNormal;
varying vec2 vUv;
varying float vWindow;

vec3 toSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  float ndl = max(dot(normalize(vNormal), uSunDir), 0.0);
  // Нормировка на высоту Солнца: крыша (нормаль вверх) получает ровно столько
  // же, сколько при опорном солнце Фазы 2 (uSunBaseY), стена — честную долю
  // N·L/sin(alt). Предел 1.25 — чтобы низкое солнце не выбеливало краску.
  float rel = min(ndl / max(uSunY, 0.05), 1.25);
  float lightNorm = uAmbient + uSun * uSunBaseY * rel;
  vec3 base = vColor * lightNorm;
  float cell = texture2D(uMap, vUv * uWindowScale / uWindowStretch).r;
  // vWindow: 1 — стена, 0 — крыша (см. geometry.ts); окна только на стенах.
  float wall = vWindow * uWindowMix;
  base *= mix(1.0, cell, wall);
  /**
   * ?look=next: проём — не «стена × 0,22» (на бумажной стене это L* ≈ 50,
   * серая сетка), а ink-константа. Замер референсов: L* оконных пятен
   * 20,2–38,9, медиана 23,8, то есть проём — настоящая чернильная точка.
   *
   * Границу проёма берём из той же текстуры, но с запасом на фильтрацию:
   * ячейка окна на продукте — ~5 px, сам проём ~2,5 px, и билинейная
   * фильтрация размывает его до состояния «серый». Поэтому доля ink
   * насыщается уже при ячейке ≤ 0,60 (это ровно тот пиксель, который замер
   * считает проёмом: (1 − cell)/0,78 > 0,5), а гасится к 0,88. Так проём
   * выходит одной чернильной точкой целиком, а не размытым градиентом.
   *
   * Сетка окон от этого не меняется: UV, шаг ячейки и uWindowStretch те же,
   * поэтому при смене масштаба сетка не расползается — меняется только цвет.
   *
   * Свет в проёме сжат до 0,35 от общего: окно на теневой стене чуть темнее,
   * но не проваливается в чёрное на тёмной стене (при uWindowInkColor L* ≈ 22
   * пиксель выходит 21,4–22,8 независимо от цвета стены). Ночью множитель
   * (1 - uWindowNight) гасит ink и возвращает прежнее поведение + свечение.
   */
  float open = 1.0 - smoothstep(0.60, 0.88, cell);
  vec3 litInk = uWindowInkColor * (1.0 + (lightNorm - 1.0) * 0.35);
  base = mix(base, litInk, open * wall * uWindowInk * (1.0 - uWindowNight));
  // Ночью краска не гаснет вместе со стенами: это слой данных, а не свет.
  // Поднимаем только ЗАЛИВКУ (L* ≤ 46 у всех красок D/E/F и у тонов эпох
  // ?look=next), бумага (L* ≥ 93) остаётся в темноте — по ней считается
  // «painted». Так D/E (краска на крыше), F (краска на стене) и ?look=next
  // (крыша по эпохе) ведут себя одинаково, а стены-бумага и крыши-бумага
  // ночью не светятся. При uNightMix = 0 (дефолт, A/B/C и ?look=slate)
  // выражение ровно ноль.
  float luma = dot(vColor, vec3(0.2126, 0.7152, 0.0722));
  float painted = 1.0 - smoothstep(0.30, 0.55, luma);
  base = mix(base, vColor * uNightPaint, painted * uNightMix);
  // Ночью ячейка окна светится: emissive-вклад сверх затемнённой стены.
  // Днём uWindowNight = 0 — выражение ровно ноль и кадр не меняется.
  float glass = clamp((1.0 - cell) / 0.78, 0.0, 1.0) * wall * uWindowNight;
  gl_FragColor = vec4(toSrgb(base + uWindowGlow * glass), 1.0);
}
`;

export function createWindowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("нет 2d-контекста для текстуры окон");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, size, size);
  // Окно: 44 % ширины ячейки, 50 % высоты этажа — тонкие проёмы как в r01.
  const w = Math.round(size * 0.44);
  const h = Math.round(size * 0.5);
  ctx.fillStyle = "#383838";
  ctx.fillRect(Math.round((size - w) / 2), Math.round(size * 0.27), w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

export type FillMaterial = {
  material: THREE.ShaderMaterial;
  uniforms: LodUniforms;
};

export function createFillMaterial(windowTexture: THREE.Texture): FillMaterial {
  const uniforms: LodUniforms = {
    uHeightMix: { value: 1 },
    uWindowMix: { value: 0 },
    uWindowStretch: { value: 1 },
    uMap: { value: windowTexture },
    uWindowScale: { value: new THREE.Vector2(1 / WINDOW_CELL_W, 1 / FLOOR_H) },
    // Солнце Фазы 0: справа и чуть с севера. Шейдер считает в мире.
    uSunDir: { value: SUN_DIR.clone() },
    uSun: { value: WALL_LIGHT.sun },
    uAmbient: { value: WALL_LIGHT.ambient },
    uSunBaseY: { value: SUN_BASE_Y },
    uSunY: { value: SUN_BASE_Y },
    uWindowNight: { value: 0 },
    uWindowGlow: { value: WINDOW_GLOW.clone() },
    uWindowInk: { value: 0 },
    uWindowInkColor: { value: new THREE.Color(WINDOW_CELL_INK) },
    uNightMix: { value: 0 },
    uNightPaint: { value: 0.9 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: THREE.DoubleSide,
  });
  return { material, uniforms };
}

export type OutlineMaterial = {
  material: LineMaterial;
};

/**
 * Контур: тот же uHeightMix, что у заливки, — иначе вертикали останутся
 * висеть в воздухе, когда дома ещё плоские.
 */
export function createOutlineMaterial(lod: LodUniforms, width: number, height: number): OutlineMaterial {
  const material = new LineMaterial({
    color: new THREE.Color(INK),
    linewidth: 1,
    worldUnits: false,
    dashed: false,
  });
  material.resolution.set(width, height);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uHeightMix = lod.uHeightMix;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform float uHeightMix;\nvec3 cityLift(vec3 p) { return vec3(p.x, p.y * uHeightMix, p.z); }",
      )
      .replace(
        "vec4 start = modelViewMatrix * vec4( instanceStart, 1.0 );",
        "vec4 start = modelViewMatrix * vec4( cityLift( instanceStart ), 1.0 );",
      )
      .replace(
        "vec4 end = modelViewMatrix * vec4( instanceEnd, 1.0 );",
        "vec4 end = modelViewMatrix * vec4( cityLift( instanceEnd ), 1.0 );",
      )
      // Схлопнувшиеся вертикали дают нулевой вектор: normalize(0) = NaN.
      // Микро-сдвиг делает такие сегменты честно вырожденными (не рисуются).
      .replace("dir = normalize( dir );", "dir = normalize( dir + vec2( 1e-6, 0.0 ) );");
  };
  return { material };
}

/**
 * Заливка крыши выбранного дома: кислота поверх сцены.
 *
 * `depthTest: false` — заливка обязана быть видна и сквозь собственные стены
 * дома (крыша выше стен, но при наклоне камеры часть пятна уходит за конёк),
 * `depthWrite: false` — не портит depth-буфер сцены, `transparent` 0.9 —
 * сквозь заливку читается форма крыши. Порядок отрисовки задаёт объект
 * (renderOrder 1001), контур — 1002: линия всегда поверх заливки.
 */
export function createSelectionFillMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: new THREE.Color(SELECTION_ACID),
    transparent: true,
    opacity: 0.9,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/**
 * Контур подсветки: толщина 2,5 CSS px (читается на телефоне), `depthTest:
 * false` и renderOrder 1002 у объекта — линия поверх домов и заливки. Тот же
 * LineMaterial, что у контуров тайлов, но независимый: LOD-контур живёт в
 * шейдере высоты, подсветке это не нужно — она уже в метрах.
 */
export function createSelectionLineMaterial(width: number, height: number): LineMaterial {
  const material = new LineMaterial({
    color: new THREE.Color(SELECTION_ACID),
    linewidth: 2.5,
    worldUnits: false,
    dashed: false,
  });
  material.depthTest = false;
  material.depthWrite = false;
  material.resolution.set(width, height);
  return material;
}
