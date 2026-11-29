/**
 * Дороги пробы: осевые линии basemap.pmtiles → плоские ленты на плите.
 *
 * Зачем свои ленты, а не LineSegments2: толщина в CSS-пикселях не масштабируется
 * с камерой (на ближнем LOD дорога была бы одной ширины с магистралью), а
 * метрическая ширина на дальнем LOD тонет в антиалиасинге. Поэтому лента
 * строится по ОСЕВОЙ линии в метрах, а её полуширина доводится в вершинном
 * шейдере: max(класс, минимум в px) + кайма. Так дорога остаётся «по классу»
 * вблизи и не исчезает вдали, при этом геометрия тайла одна и статична.
 *
 * Цвета — токены проекта: полотно #FFFFFF, кайма #8A8A85 (см. TOKENS).
 * Вся дорога тайла — ОДИН BufferGeometry и ОДИН draw call: полотно и кайма
 * различаются цветом вершины и высотой (кайма на 2 см ниже).
 *
 * Стыки: на каждом узле осевой считается miter-направление (биссектриса), так
 * что соседние сегменты делят одни и те же смещённые точки и разрывов нет.
 * В шейдере это направление не единичное — его длина равна miter-фактору,
 * поэтому при доводке до минимальной ширины стык не расходится.
 */

import * as THREE from "three";
import type { XY } from "./projection";
import type { RoadLine } from "./basemap";
import { testPlateMask, type Rect } from "./terrain";

/** Полуширина полотна по исходному highway (OSM), м — «магистраль шире переулка». */
const ROAD_HALF: Record<string, number> = {
  motorway: 11,
  motorway_link: 7,
  trunk: 10,
  trunk_link: 7,
  primary: 7.5,
  primary_link: 5.5,
  secondary: 6.5,
  secondary_link: 5,
  tertiary: 5,
  tertiary_link: 4,
  residential: 3.4,
  unclassified: 3,
  living_street: 2.4,
  pedestrian: 2,
  service: 1.8,
  road: 2.4,
};
const DEFAULT_HALF = 3;

/** Кайма: минимум в метрах у ближнего LOD (дальше — доводка до 0.85 px). */
export const ROAD_CASING_MIN_M = 1.6;

export const ROAD_COLORS = { body: "#FFFFFF", casing: "#8A8A85" } as const;

/**
 * Минимумы в CSS px: на дальнем LOD метрическая ширина переулка — 0,05 px,
 * поэтому полуширина доводится до 0,9 px полотна и 0,45 px каймы (всего ~2,7 px
 * с каймой). Без этого дороги на H=4400 не видны вообще.
 */
export const ROAD_MIN_PX = { halfBody: 0.9, casing: 0.45 } as const;

export type RoadUniforms = {
  /** Полуширина полотна, м: max(класс, минимум в px). */
  uMinHalfBody: { value: number };
  /** Кайма поверх класса, м. */
  uCasing: { value: number };
};

/** Полуширина полотна по классу дороги, м. */
export const roadHalf = (cls: string): number => ROAD_HALF[cls] ?? DEFAULT_HALF;

type Build = {
  pos: number[];
  nor: number[];
  col: number[];
  /** Направление смещения (единичное × miter), xz. */
  off: number[];
  /** Полуширина полотна, м. */
  half: number[];
  /** 1 — вершина каймы (полотно + uCasing), 0 — полотно. */
  casing: number[];
};

const pushVertex = (
  build: Build,
  x: number,
  y: number,
  z: number,
  ox: number,
  oz: number,
  half: number,
  casing: number,
  color: THREE.Color,
) => {
  build.pos.push(x, y, z);
  build.nor.push(0, 1, 0);
  build.col.push(color.r, color.g, color.b);
  build.off.push(ox, oz);
  build.half.push(half);
  build.casing.push(casing);
};

const CASING_COLOR = new THREE.Color(ROAD_COLORS.casing);
const BODY_COLOR = new THREE.Color(ROAD_COLORS.body);

/**
 * Ленты дорог тайла в один BufferGeometry. yCasing/yBody — уровни слоёв
 * (кайма ниже полотна, чтобы не было z-fight на стыке).
 */
export function buildRoadGeometry(roads: RoadLine[], yCasing: number, yBody: number): THREE.BufferGeometry | null {
  const build: Build = { pos: [], nor: [], col: [], off: [], half: [], casing: [] };
  let segments = 0;

  for (const road of roads) {
    const pts = road.pts;
    const count = pts.length;
    if (count < 2) continue;
    const half = roadHalf(road.cls);

    // Нормали сегментов и miter-смещения в узлах.
    const nx: number[] = [];
    const nz: number[] = [];
    for (let i = 0; i < count - 1; i++) {
      const dx = pts[i + 1][0] - pts[i][0];
      const dz = pts[i + 1][1] - pts[i][1];
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) {
        nx.push(0);
        nz.push(0);
        continue;
      }
      nx.push(dz / len);
      nz.push(-dx / len);
    }
    const offX: number[] = [];
    const offZ: number[] = [];
    for (let i = 0; i < count; i++) {
      const before = Math.max(0, i - 1);
      const after = Math.min(count - 2, i);
      const n0x = nx[before];
      const n0z = nz[before];
      const n1x = nx[after];
      const n1z = nz[after];
      // Концы — чистая нормаль сегмента.
      if (i === 0 || i === count - 1 || (n0x === 0 && n0z === 0) || (n1x === 0 && n1z === 0)) {
        offX.push(i === 0 ? n1x : n0x);
        offZ.push(i === 0 ? n1z : n0z);
        continue;
      }
      const sx = n0x + n1x;
      const sz = n0z + n1z;
      const slen = Math.hypot(sx, sz);
      if (slen < 1e-3) {
        offX.push(n1x);
        offZ.push(n1z);
        continue;
      }
      const mx = sx / slen;
      const mz = sz / slen;
      // miter-фактор = 1/cos(θ/2); на острых углах ограничен, иначе «шипы».
      const dot = mx * n1x + mz * n1z;
      const miter = Math.min(2.5, 1 / Math.max(0.4, dot));
      offX.push(mx * miter);
      offZ.push(mz * miter);
    }

    for (let i = 0; i < count - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      if (Math.hypot(bx - ax, bz - az) < 1e-4) continue;
      const oax = offX[i];
      const oaz = offZ[i];
      const obx = offX[i + 1];
      const obz = offZ[i + 1];

      // кайма (ниже) и полотно (выше) — по одному quad, с общей осевой
      for (const casing of [1, 0]) {
        const y = casing ? yCasing : yBody;
        const color = casing ? CASING_COLOR : BODY_COLOR;
        const flag = casing;
        // a(+) → b(+) → b(−) → a(−)
        pushVertex(build, ax, y, az, oax, oaz, half, flag, color);
        pushVertex(build, bx, y, bz, obx, obz, half, flag, color);
        pushVertex(build, bx, y, bz, -obx, -obz, half, flag, color);
        pushVertex(build, ax, y, az, -oax, -oaz, half, flag, color);
        segments++;
      }
    }
  }

  if (build.pos.length === 0) return null;

  const index = new Uint32Array(segments * 2 * 3);  for (let q = 0; q < segments; q++) {
    const v = q * 4;
    const o = q * 6;
    index[o] = v;
    index[o + 1] = v + 1;
    index[o + 2] = v + 2;
    index[o + 3] = v;
    index[o + 4] = v + 2;
    index[o + 5] = v + 3;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(build.pos), 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(build.nor), 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(build.col), 3));
  geometry.setAttribute("aOffset", new THREE.BufferAttribute(new Float32Array(build.off), 2));
  geometry.setAttribute("aHalf", new THREE.BufferAttribute(new Float32Array(build.half), 1));
  geometry.setAttribute("aCasing", new THREE.BufferAttribute(new Float32Array(build.casing), 1));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/** Байт в геометрии дорог (все атрибуты + индекс). */
export const roadGeometryBytes = (geometry: THREE.BufferGeometry): number => {
  let bytes = 0;
  for (const attribute of Object.values(geometry.attributes)) {
    bytes += (attribute as THREE.BufferAttribute).array.byteLength;
  }
  const index = geometry.getIndex();
  if (index) bytes += index.array.byteLength;
  return bytes;
};

/**
 * Материал дорог: Lambert (принимает тени домов) + доводка толщины в вершинном
 * шейдере + обрезка по району плиты, как у заливок (см. createAreaMaterial).
 * Один материал на все тайлы, поэтому смена ширины — это два uniform'а.
 */
export function createRoadMaterial(clip: Rect): {
  material: THREE.MeshLambertMaterial;
  uniforms: RoadUniforms;
} {
  const uniforms: RoadUniforms = {
    uMinHalfBody: { value: 1 },
    uCasing: { value: ROAD_CASING_MIN_M },
  };
  const material = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  // Полотно и кайма режутся по контуру плиты (stencil-маска, см. terrain.ts).
  testPlateMask(material);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uMinHalfBody = uniforms.uMinHalfBody;
    shader.uniforms.uCasing = uniforms.uCasing;
    shader.uniforms.uClipMin = { value: new THREE.Vector2(clip.minX, clip.minZ) };
    shader.uniforms.uClipMax = { value: new THREE.Vector2(clip.maxX, clip.maxZ) };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\n" +
          "attribute vec2 aOffset;\n" +
          "attribute float aHalf;\n" +
          "attribute float aCasing;\n" +
          "uniform float uMinHalfBody;\n" +
          "uniform float uCasing;\n" +
          "varying vec3 vClipWorld;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n" +
          "float halfWidth = max(aHalf, uMinHalfBody) + aCasing * uCasing;\n" +
          "transformed.x += aOffset.x * halfWidth;\n" +
          "transformed.z += aOffset.y * halfWidth;\n" +
          "vClipWorld = transformed;",
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform vec2 uClipMin;\nuniform vec2 uClipMax;\nvarying vec3 vClipWorld;",
      )
      .replace(
        "#include <clipping_planes_fragment>",
        "#include <clipping_planes_fragment>\n" +
          "if (vClipWorld.x < uClipMin.x || vClipWorld.x > uClipMax.x || vClipWorld.z < uClipMin.y || vClipWorld.z > uClipMax.y) discard;",
      );
  };
  material.customProgramCacheKey = () => "road-clip";
  return { material, uniforms };
}
