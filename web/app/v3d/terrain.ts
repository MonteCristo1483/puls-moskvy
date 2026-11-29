/**
 * Земля, плита и свет пробы Фазы 2.
 *
 * Цвета — токены проекта (не подбираем на глаз):
 *   земля #F2F1EC, вода #9FBCC8, зелень #DCE3CE, плита #0B0B0C,
 *   hazard #F2671B.
 *
 * Свет выставлен так, чтобы ЦВЕТА ОСТАЛИСЬ ТОКЕНАМИ: Lambert в three r187
 * физический, диффуз = albedo * (света) / π, поэтому hemi + sun·N·L = π.
 * Для горизонтальной грани N·L = sunDir.y = 0.7169, отсюда
 *   hemi 2.073 + sun 1.489 · 0.7169 = 3.1405 ≈ π,
 * то есть освещённая земля рендерится ровно #F2F1EC, а тень — 0.66 от неё
 * (HEMI/π = 0.66), как мягкая тень r01.
 *
 * Плита: верх на уровне земли, торец 14 м вниз, hazard-полосы 45° «маячками»
 * у торцов каждой грани (как в r01), сверху светлая кромка. Геометрия
 * пересобирается без аллокаций: массивы преаллоцированы, меняются значения.
 */

import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

export const TOKENS = {
  land: "#F2F1EC",
  water: "#9FBCC8",
  green: "#DCE3CE",
  plinth: "#0B0B0C",
  hazard: "#F2671B",
  rim: "#FBFAF6",
} as const;

export const PLATE = {
  /** Глубина торца на ближнем LOD, м. */
  thickness: 14,
  /**
   * Глубина торца на дальнем LOD, м. На городском масштабе 14 м — это ~2 px,
   * и hazard читается точками: торец вытягивается до 40 м, чтобы полосы
   * укладывались в 2–3 px и чередование было видно (как в r01/r16).
   */
  farThickness: 40,
  /** Границы плавного перехода по высоте кадра, м. */
  growFrom: 2000,
  growTo: 3200,
  /** Ширина светлой кромки сверху, м. */
  rimWidth: 1.6,
  /** Hazard: период и ширина полосы, м (масштабируются от толщины торца). */
  hazardPeriod: 3,
  hazardBand: 1.35,
  /** Доля длины грани от торца, занятая «маячком» (r01: полосы у углов). */
  hazardShare: 0.075,
  hazardMin: 22,
  hazardMax: 420,
} as const;

/** Сглаживание 0→1 на отрезке. */
const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/**
 * Толщина торца плиты по высоте кадра: 14 м вблизи, 40 м на городском
 * масштабе, плавно между growFrom и growTo.
 */
export function plateThicknessFor(viewHeight: number): number {
  return PLATE.thickness + (PLATE.farThickness - PLATE.thickness) * smoothstep(PLATE.growFrom, PLATE.growTo, viewHeight);
}

/**
 * Период hazard-полос, м: на толстом торце мелкая полоса 3 м — это доли
 * пикселя, поэтому период едет вместе с толщиной (минимум — токен 3 м).
 */
export function hazardPeriodFor(thickness: number): number {
  return Math.max(PLATE.hazardPeriod, thickness * 0.9);
}

/** Высота бумаги за плитой: всегда на 15 см ниже ЕЁ НИЗА (иначе виден зазор под торцом). */
export function paperLevelFor(thickness: number): number {
  return LEVELS.plateTop - thickness - 0.15;
}

/** Уровни: земля/зелень/вода/дороги — тонкие подкладки, дома стоят на y=0. */
export const LEVELS = {
  plateTop: -0.25,
  green: -0.2,
  water: -0.15,
  /** Дороги выше воды (мосты) и ниже домов; кайма — на 2 см под полотном. */
  roadCasing: -0.11,
  roadBody: -0.09,
  rim: -0.23,
  rimLine: -0.02,
} as const;

/** Сумма интенсивностей = π: освещённая горизонталь даёт ровно токен. */
export const LIGHT = { hemi: 2.073, sun: 1.489 } as const;

/** Направление солнца — как в Фазе 0 (справа и чуть с севера). */
export const SUN_DIR = new THREE.Vector3(0.5, 1.15, -1).normalize();

/** sin высоты опорного солнца: по нему нормирован свет при любом часе. */
export const SUN_BASE_Y = SUN_DIR.y;

/**
 * Ночь: доля дневной засветки и цвет «бумаги». Днём все множители равны 1 /
 * дневному цвету, поэтому кадр без `?t=` не меняется ни на пиксель.
 */
export const NIGHT = {
  /** Глухая ночь: небо (hemi) — 5,5 % дневного, фон — «чернильный». */
  ambient: 0.055,
  sky: "#11161E",
  /** Unlit-детали плиты (торец hazard, кромка) ночью гасим до 12 %. */
  exposure: 0.12,
  /** Ниже этой высоты Солнца — ночь, выше `dayDeg` — полный день. */
  duskDeg: -6,
  dayDeg: 6,
  /** Прямое Солнце гасим ниже −2° и зажигаем к +2°. */
  sunOffDeg: -2,
  sunOnDeg: 2,
  /** Предел роста прямого света у горизонта (доля от дневного). */
  maxSunScale: 6.5,
} as const;

export type SunLighting = {
  /** Интенсивность неба (HemisphereLight). */
  hemi: number;
  /** Интенсивность Солнца (DirectionalLight). */
  sun: number;
  /** Доля дневной засветки 0…1. */
  day: number;
  /** Ночь 0…1 (1 — глухая): окна, фон, unlit-детали. */
  night: number;
  /** Доля неба от дневного (для uAmbient стен). */
  ambientShare: number;
  /** Доля прямого света от дневного (для uSun стен). */
  sunUp: number;
  /** sin высоты Солнца, не меньше 0.05 — делитель нормировки стен. */
  sinAlt: number;
  /** Засветка unlit-деталей (торец/кромка плиты) 0…1. */
  exposure: number;
};

/**
 * Свет по направлению на Солнце. Днём суммы те же, что в Фазе 2:
 * hemi + sun·sin(alt) = π, поэтому освещённая земля/вода/зелень рендерятся
 * ровно токенами при ЛЮБОЙ высоте Солнца; крыши и стены нормируются в своём
 * шейдере тем же способом. Ночью небо гаснет до `NIGHT.ambient`, а прямое
 * Солнце выключается — тогда картинку держат окна и фон.
 */
export function lightingFor(sunDir: THREE.Vector3): SunLighting {
  const sinAltRaw = THREE.MathUtils.clamp(sunDir.y, -1, 1);
  const altitudeDeg = (Math.asin(sinAltRaw) * 180) / Math.PI;
  const day = smoothstep(NIGHT.duskDeg, NIGHT.dayDeg, altitudeDeg);
  const night = 1 - day;
  const ambientShare = NIGHT.ambient + (1 - NIGHT.ambient) * day;
  const sunUp = smoothstep(NIGHT.sunOffDeg, NIGHT.sunOnDeg, altitudeDeg);
  const hemi = LIGHT.hemi * ambientShare;
  const sinAlt = Math.max(sinAltRaw, 0.05);
  // Нормировка на токен: (hemi + sun·sinAlt) = π. У горизонта рост ограничен.
  const raw = sinAltRaw > 0.02 ? (Math.PI - hemi) / sinAltRaw : 0;
  const sun = Math.min(raw, LIGHT.sun * NIGHT.maxSunScale) * sunUp;
  return {
    hemi,
    sun,
    day,
    night,
    ambientShare,
    sunUp,
    sinAlt,
    exposure: NIGHT.exposure + (1 - NIGHT.exposure) * day,
  };
}

export type Rect = { minX: number; maxX: number; minZ: number; maxZ: number };

/* ------------------------------------------------------------------ свет */

export type LightRig = { sun: THREE.DirectionalLight; hemi: THREE.HemisphereLight };

export function createLightRig(): LightRig {
  // Небо и земля белые: иначе токен земли уедет по оттенку.
  const hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, LIGHT.hemi);
  hemi.name = "hemi";
  const sun = new THREE.DirectionalLight(0xffffff, LIGHT.sun);
  sun.name = "sun";
  // Позицию ставим сразу: направление directional = position − target.
  // Если её не задать, при выключенных тенях солнце светит «из нуля» (0,0,0) и
  // вклад солнца пропадает — земля темнеет до hemi/π (проверено по пикселю).
  sun.position.copy(SUN_DIR).multiplyScalar(3000);
  sun.target.position.set(0, 0, 0);
  const camera = sun.shadow.camera;
  camera.left = -1000;
  camera.right = 1000;
  camera.top = 1000;
  camera.bottom = -1000;
  camera.near = 1;
  camera.far = 9000;
  camera.updateProjectionMatrix();
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 1.5;
  sun.castShadow = false;
  return { sun, hemi };
}

/* --------------------------------------------------------------- земля */

/** Плоский материал земли/воды/зелени: цвет-токен + приём теней. */
export function createAreaMaterial(hex: string, clip?: Rect): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({
    color: new THREE.Color(hex),
    side: THREE.DoubleSide,
  });
  if (!clip) return material;
  // Полигоны тайлов выходят за район плиты на буфер: режем их в фрагменте,
  // чтобы заливки не висели над бумагой за кромкой.
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uClipMin = { value: new THREE.Vector2(clip.minX, clip.minZ) };
    shader.uniforms.uClipMax = { value: new THREE.Vector2(clip.maxX, clip.maxZ) };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vClipWorld;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvClipWorld = position;");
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
  material.customProgramCacheKey = () => `area-clip-${hex}`;
  return material;
}

/**
 * Внешняя земля: далеко за плитой, чтобы кадр не обрывался. Плоскость лежит на
 * y=0 и опускается вниз по низу торца (paperLevelFor) — иначе под торцом
 * видна щель на толщину плиты.
 */
export function createGround(): THREE.Mesh {
  const geometry = new THREE.PlaneGeometry(60_000, 60_000, 1, 1);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, createAreaMaterial(TOKENS.land));
  mesh.name = "ground";
  mesh.receiveShadow = true;
  mesh.renderOrder = 0;
  return mesh;
}

/* --------------------------------------------------------------- плита */

const SIDE_VERTEX = /* glsl */ `
attribute float aU;
attribute float aV;
attribute float aSide;

varying float vU;
varying float vV;
varying float vSide;

void main() {
  vU = aU;
  vV = aV;
  vSide = aSide;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SIDE_FRAGMENT = /* glsl */ `
uniform vec3 uBase;
uniform vec3 uHazard;
uniform float uPeriod;
uniform float uBand;
uniform float uShare;
uniform float uMin;
uniform float uMax;
uniform float uDim;

varying float vU;
varying float vV;
varying float vSide;

vec3 toSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  // «Маячок» у обоих торцов грани: длина растёт с плитой, но в пределах.
  float beacon = clamp(vSide * uShare, uMin, uMax);
  float edge = min(vU, vSide - vU);
  // 45°-полосы; на дальнем LOD период 3 м < 1 px, поэтому край полосы
  // сглаживаем по производной — иначе hazard превращается в шум пикселей.
  float coord = (vU + vV) / uPeriod;
  float aa = max(fwidth(coord), 0.0001);
  float stripe = smoothstep(uBand / uPeriod - aa, uBand / uPeriod + aa, fract(coord));
  float hazard = step(edge, beacon) * stripe;
  vec3 color = mix(uBase, uHazard, hazard);
  // Торец не освещается (unlit): ночью его гасит тот же множитель, что и
  // остальную unlit-обвязку плиты, иначе hazard остаётся дневным пятном.
  gl_FragColor = vec4(toSrgb(color * uDim), 1.0);
}
`;

export type PlateHandle = {
  group: THREE.Group;
  top: THREE.Mesh;
  sides: THREE.Mesh;
  rim: THREE.Mesh;
  line: LineSegments2;
  /** Прямоугольник плиты и толщина торца в метрах; пересборка — без аллокаций. */
  update: (rect: Rect, thickness: number) => void;
  /** Толщина торца сейчас, м. */
  thickness: () => number;
  /**
   * Засветка unlit-обвязки (0…1): торец hazard, светлая кромка и её линия.
   * 1 — дневной вид по умолчанию; ночью `lightingFor().exposure`.
   */
  setExposure: (value: number) => void;
  setResolution: (width: number, height: number) => void;
  dispose: () => void;
};

export function createPlate(): PlateHandle {
  const group = new THREE.Group();
  group.name = "plate";

  /* верх: земля на уровне плиты */
  const topPositions = new Float32Array(6 * 3);
  const topNormals = new Float32Array(6 * 3);
  for (let i = 0; i < 6; i++) topNormals[i * 3 + 1] = 1;
  const topGeometry = new THREE.BufferGeometry();
  topGeometry.setAttribute("position", new THREE.BufferAttribute(topPositions, 3));
  topGeometry.setAttribute("normal", new THREE.BufferAttribute(topNormals, 3));
  const topMaterial = createAreaMaterial(TOKENS.land);
  const top = new THREE.Mesh(topGeometry, topMaterial);
  top.name = "plate-top";
  top.receiveShadow = true;
  top.renderOrder = 0;
  top.frustumCulled = false;

  /* торцы: hazard 45° в шейдере, 4 грани в одном меше */
  const sides = 4;
  const sidePositions = new Float32Array(sides * 6 * 3);
  const sideU = new Float32Array(sides * 6);
  const sideV = new Float32Array(sides * 6);
  const sideLen = new Float32Array(sides * 6);
  const sideGeometry = new THREE.BufferGeometry();
  sideGeometry.setAttribute("position", new THREE.BufferAttribute(sidePositions, 3));
  sideGeometry.setAttribute("aU", new THREE.BufferAttribute(sideU, 1));
  sideGeometry.setAttribute("aV", new THREE.BufferAttribute(sideV, 1));
  sideGeometry.setAttribute("aSide", new THREE.BufferAttribute(sideLen, 1));
  const sideMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uBase: { value: new THREE.Color(TOKENS.plinth) },
      uHazard: { value: new THREE.Color(TOKENS.hazard) },
      uPeriod: { value: PLATE.hazardPeriod },
      uBand: { value: PLATE.hazardBand },
      uShare: { value: PLATE.hazardShare },
      uMin: { value: PLATE.hazardMin },
      uMax: { value: PLATE.hazardMax },
      uDim: { value: 1 },
    },
    vertexShader: SIDE_VERTEX,
    fragmentShader: SIDE_FRAGMENT,
    side: THREE.DoubleSide,
  });
  const sidesMesh = new THREE.Mesh(sideGeometry, sideMaterial);
  sidesMesh.name = "plate-sides";
  sidesMesh.frustumCulled = false;
  sidesMesh.renderOrder = 1;

  /* светлая кромка сверху: плоская полоса + линия на самом краю */
  const rimPositions = new Float32Array(4 * 6 * 3);
  const rimNormals = new Float32Array(4 * 6 * 3);
  for (let i = 0; i < 4 * 6; i++) rimNormals[i * 3 + 1] = 1;
  const rimGeometry = new THREE.BufferGeometry();
  rimGeometry.setAttribute("position", new THREE.BufferAttribute(rimPositions, 3));
  rimGeometry.setAttribute("normal", new THREE.BufferAttribute(rimNormals, 3));
  const rimMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(TOKENS.rim), side: THREE.DoubleSide });
  const rim = new THREE.Mesh(rimGeometry, rimMaterial);
  rim.name = "plate-rim";
  rim.frustumCulled = false;
  rim.renderOrder = 1;

  const linePositions = new Float32Array(8 * 2 * 3);
  const lineGeometry = new LineSegmentsGeometry();
  lineGeometry.setPositions(linePositions);
  const lineMaterial = new LineMaterial({
    color: new THREE.Color(TOKENS.rim),
    linewidth: 1.2,
    worldUnits: false,
  });
  const line = new LineSegments2(lineGeometry, lineMaterial);
  line.name = "plate-rim-line";
  line.frustumCulled = false;
  line.renderOrder = 2;

  group.add(top, sidesMesh, rim, line);

  /* ------------------------------------------------------------ обновление */

  let currentThickness: number = PLATE.thickness;
  /** Базовые цвета unlit-кромки: экспозиция их только множит (1 — как было). */
  const rimBase = new THREE.Color(TOKENS.rim);
  const lineBase = new THREE.Color(TOKENS.rim);

  const writeQuad = (
    positions: Float32Array,
    normals: Float32Array | null,
    offset: number,
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
  ) => {
    // Вершины против часовой, если смотреть СВЕРХУ: иначе грань back-facing,
    // DoubleSide разворачивает нормаль вниз и солнце перестаёт её освещать
    // (проверено пикселем: земля давала ровно hemi/π вместо токена).
    const quad = [a, c, b, a, d, c];
    for (let i = 0; i < 6; i++) {
      positions[(offset * 6 + i) * 3] = quad[i][0];
      positions[(offset * 6 + i) * 3 + 1] = quad[i][1];
      positions[(offset * 6 + i) * 3 + 2] = quad[i][2];
      if (normals) {
        normals[(offset * 6 + i) * 3] = 0;
        normals[(offset * 6 + i) * 3 + 1] = 1;
        normals[(offset * 6 + i) * 3 + 2] = 0;
      }
    }
  };

  const update = (rect: Rect, thickness: number) => {
    const { minX, maxX, minZ, maxZ } = rect;
    const y = LEVELS.plateTop;
    const bottom = y - thickness;
    currentThickness = thickness;
    // Hazard: период полос едет вместе с толщиной торца, иначе на 40 м мелкая
    // полоса 3 м — доли пикселя и торец становится ровным серым.
    const period = hazardPeriodFor(thickness);
    sideMaterial.uniforms.uPeriod.value = period;
    sideMaterial.uniforms.uBand.value = period * (PLATE.hazardBand / PLATE.hazardPeriod);

    // верх плиты (2 треугольника)
    writeQuad(topPositions, topNormals, 0, [minX, y, minZ], [maxX, y, minZ], [maxX, y, maxZ], [minX, y, maxZ]);
    topGeometry.getAttribute("position").needsUpdate = true;
    topGeometry.getAttribute("normal").needsUpdate = true;
    topGeometry.computeBoundingSphere();

    // торцы: 4 грани; UV в метрах, чтобы 45° были честными
    const edges: [number, number, number, number][] = [
      [minX, minZ, maxX, minZ],
      [maxX, minZ, maxX, maxZ],
      [maxX, maxZ, minX, maxZ],
      [minX, maxZ, minX, minZ],
    ];
    for (let e = 0; e < edges.length; e++) {
      const [x0, z0, x1, z1] = edges[e];
      const len = Math.hypot(x1 - x0, z1 - z0);
      const base = e * 6;
      const corners: [number, number, number][] = [
        [x0, bottom, z0],
        [x1, bottom, z1],
        [x1, y, z1],
        [x0, y, z0],
      ];
      const u = [0, len, len, 0];
      const v = [thickness, thickness, 0, 0];
      const order = [0, 3, 2, 0, 2, 1]; // низ-лево → верх → низ-право
      for (let i = 0; i < 6; i++) {
        const corner = corners[order[i]];
        sidePositions[(base + i) * 3] = corner[0];
        sidePositions[(base + i) * 3 + 1] = corner[1];
        sidePositions[(base + i) * 3 + 2] = corner[2];
        sideU[base + i] = u[order[i]];
        sideV[base + i] = v[order[i]];
        sideLen[base + i] = len;
      }
    }
    sideGeometry.getAttribute("position").needsUpdate = true;
    sideGeometry.getAttribute("aU").needsUpdate = true;
    sideGeometry.getAttribute("aV").needsUpdate = true;
    sideGeometry.getAttribute("aSide").needsUpdate = true;
    sideGeometry.computeBoundingSphere();

    // светлая кромка: полоса вдоль края, внутрь на rimWidth
    const inset = PLATE.rimWidth;
    const rimQuads: [number, number, number, number, number, number, number, number][] = [
      [minX, minZ, maxX, minZ, maxX, minZ + inset, minX, minZ + inset],
      [maxX, minZ, maxX, maxZ, maxX - inset, maxZ, maxX - inset, minZ],
      [maxX, maxZ, minX, maxZ, minX, maxZ - inset, maxX, maxZ - inset],
      [minX, maxZ, minX, minZ, minX + inset, minZ, minX + inset, maxZ],
    ];
    for (let q = 0; q < 4; q++) {
      const [ax, az, bx, bz, cx, cz, dx, dz] = rimQuads[q];
      writeQuad(
        rimPositions,
        rimNormals,
        q,
        [ax, LEVELS.rim, az],
        [bx, LEVELS.rim, bz],
        [cx, LEVELS.rim, cz],
        [dx, LEVELS.rim, dz],
      );
    }
    rimGeometry.getAttribute("position").needsUpdate = true;
    rimGeometry.getAttribute("normal").needsUpdate = true;
    rimGeometry.computeBoundingSphere();

    // линия кромки: 4 отрезка по внешнему контуру
    const lineAttr = lineGeometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
    const lineArray = lineAttr.data.array as Float32Array;
    const segments: [number, number, number, number][] = [
      [minX, minZ, maxX, minZ],
      [maxX, minZ, maxX, maxZ],
      [maxX, maxZ, minX, maxZ],
      [minX, maxZ, minX, minZ],
    ];
    for (let s = 0; s < segments.length; s++) {
      const [ax, az, bx, bz] = segments[s];
      const base = s * 6;
      lineArray[base] = ax;
      lineArray[base + 1] = LEVELS.rimLine;
      lineArray[base + 2] = az;
      lineArray[base + 3] = bx;
      lineArray[base + 4] = LEVELS.rimLine;
      lineArray[base + 5] = bz;
    }
    lineAttr.data.needsUpdate = true;
  };

  update({ minX: -100, maxX: 100, minZ: -100, maxZ: 100 }, PLATE.thickness);

  return {
    group,
    top,
    sides: sidesMesh,
    rim,
    line,
    update,
    thickness: () => currentThickness,
    setExposure: (value) => {
      const exposure = Math.min(1, Math.max(0, value));
      sideMaterial.uniforms.uDim.value = exposure;
      rimMaterial.color.copy(rimBase).multiplyScalar(exposure);
      lineMaterial.color.copy(lineBase).multiplyScalar(exposure);
    },
    setResolution: (width, height) => lineMaterial.resolution.set(width, height),
    dispose: () => {
      topGeometry.dispose();
      topMaterial.dispose();
      sideGeometry.dispose();
      sideMaterial.dispose();
      rimGeometry.dispose();
      rimMaterial.dispose();
      lineGeometry.dispose();
      lineMaterial.dispose();
    },
  };
}
