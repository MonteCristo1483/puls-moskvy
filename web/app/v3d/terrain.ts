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
 * Плита: верх — триангуляция контура города (список колец в метрах сцены),
 * торец ~1 % наибольшего размера плиты (зажим 14…600 м), hazard-полосы 45°
 * «маячками» от углов контура (поворот > 25°), сверху светлая кромка.
 * Геометрия преаллоцируется под число точек колец и пересобирается без
 * аллокаций: меняются значения в готовых массивах.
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
  /** Глубина торца на ближнем LOD, м: нижняя граница зажима. */
  thickness: 14,
  /**
   * Доля наибольшего размера плиты в толщине торца. На плите 73×90 км торец
   * 14/40 м — доли пикселя и невидим, поэтому торец = 1 % размера, но в
   * зажиме 14…600 м (низ — токен ближнего LOD, верх — предел макета).
   */
  sizeShare: 0.01,
  /** Верхняя граница толщины торца, м. */
  maxThickness: 600,
  /** Границы плавного перехода по высоте кадра, м. */
  growFrom: 2000,
  growTo: 3200,
  /** Ширина светлой кромки сверху, м. */
  rimWidth: 1.6,
  /** Hazard: период и ширина полосы, м (масштабируются от толщины торца). */
  hazardPeriod: 3,
  hazardBand: 1.35,
  /**
   * Угол контура: смена направления больше 25°. Одного порога мало — «пила»
   * упрощённого контура даёт поворот > 25° почти на каждой вершине (1749 из
   * 2288), поэтому угол обязан быть ещё и локальным максимумом поворота в
   * окне ±cornerWindow метров вдоль контура.
   */
  cornerDeg: 25,
  cornerWindow: 1200,
  /**
   * Маячок от угла вдоль ребра: длина = beaconShare × торец, зажим
   * hazardMin…hazardMax. На городском LOD 420 м — это ~4 px, то есть маячок
   * виден так же, как полосы hazard (период 0,9 × торец).
   */
  beaconShare: 3,
  hazardMin: 22,
  hazardMax: 420,
  /** Не больше маячков на ребро: по одному с каждого конца. */
  hazardPerEdge: 2,
} as const;

/** Сглаживание 0→1 на отрезке. */
const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/**
 * Толщина торца по размеру плиты: ~1 % наибольшего размера в зажиме 14…600 м.
 * Для контура города (90,16 км) это 600 м (верхний зажим), для района 5 км —
 * 50 м.
 */
export function plateSizeThickness(spanM: number): number {
  if (!(spanM > 0)) return PLATE.thickness;
  return Math.min(PLATE.maxThickness, Math.max(PLATE.thickness, spanM * PLATE.sizeShare));
}

/**
 * Толщина торца плиты по высоте кадра: 14 м вблизи, ~1 % размера плиты на
 * городском масштабе, плавно между growFrom и growTo.
 */
export function plateThicknessFor(viewHeight: number, spanM = 0): number {
  const far = plateSizeThickness(spanM);
  return PLATE.thickness + (far - PLATE.thickness) * smoothstep(PLATE.growFrom, PLATE.growTo, viewHeight);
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

/** Точка контура в метрах сцены: [x, z] (x — восток, z — юг). */
export type RingPoint = readonly [number, number];

/** Кольцо контура в метрах сцены, без повторной замыкающей точки. */
export type Ring = ReadonlyArray<RingPoint>;

/**
 * Кольца плиты: первое — основной контур (в первом кадре только он), дальше
 * эксклавы. Москва не односвязная (union районов даёт 10 фрагментов), поэтому
 * API плиты — список колец, а не один контур.
 */
export type PlateRings = ReadonlyArray<Ring>;

export type PlateBounds = {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Ширина и высота по осям, м. */
  width: number;
  height: number;
  /** Наибольший размер плиты, м — от него считается толщина торца. */
  span: number;
};

/** Ориентированная площадь кольца (shoelace) в м², знак — обход. */
export function ringSignedArea(ring: Ring): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    area += x0 * z1 - x1 * z0;
  }
  return area / 2;
}

/** Границы плиты по всем кольцам, м сцены. */
export function plateBoundsOf(rings: PlateRings): PlateBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const ring of rings) {
    for (const [x, z] of ring) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!(minX <= maxX) || !(minZ <= maxZ)) {
    return { minX: 0, maxX: 0, minZ: 0, maxZ: 0, width: 0, height: 0, span: 0 };
  }
  const width = maxX - minX;
  const height = maxZ - minZ;
  return { minX, maxX, minZ, maxZ, width, height, span: Math.max(width, height) };
}

/** Наибольший размер плиты, м — вход plateThicknessFor. */
export function plateSpanOf(rings: PlateRings): number {
  return plateBoundsOf(rings).span;
}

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

/* ------------------------------------------------------- маска по контуру */

/**
 * Контурная маска заливок — на stencil-буфере, без текстуры и без обрезки
 * геометрии на CPU.
 *
 * Почему stencil, а не SDF/текстура: кромка плиты — точный полигон, и stencil
 * даёт ровно её растрированную кромку (с MSAA), а не ступеньку размером
 * «метр на тексель». Платить за это нужно одним проходом записи маски: верх
 * плиты и так рисуется каждый кадр, добавляется одна stencil-операция на
 * фрагмент. Видимые заливки по замеру на H=56 000 — зелень 1,0 %, вода 0,02 %,
 * дороги 2,4 % кадра (пиксельный классификатор), то есть тест платят ≈ 3,4 %
 * пикселей; на близких высотах заливок в кадре ещё меньше. Замер 90 кадров пана:
 * база 56 fps / 17,7 мс, p95 18,2; с маской 56 / 17,7, p95 18,1–18,5; та же
 * сборка с выключенной в рантайме stencil-маской 56 / 17,7, p95 18,2 — то есть
 * маска не стоит ни одного кадра. Обрезка геометрии на CPU стоила бы нуля в
 * кадре, но у дорог это ленты: резать их по контуру пришлось бы по
 * треугольникам на каждом тайле, а выигрыш — доли процента кадра.
 *
 * Порядок важен: верх плиты пишет маску (renderOrder 0, материал создан
 * раньше домов), заливки и дороги (renderOrder 1…3) её проверяют. Бумага под
 * плитой маску не пишет — поэтому за кромкой заливок нет вовсе.
 */
export const PLATE_STENCIL_REF = 1;

/** Верх плиты пишет маску: всегда 1 внутри контура (или эксклава). */
export function writePlateMask(material: THREE.Material): void {
  material.stencilWrite = true;
  material.stencilRef = PLATE_STENCIL_REF;
  material.stencilWriteMask = 0xff;
  material.stencilFuncMask = 0xff;
  material.stencilFunc = THREE.AlwaysStencilFunc;
  material.stencilFail = THREE.KeepStencilOp;
  material.stencilZFail = THREE.KeepStencilOp;
  material.stencilZPass = THREE.ReplaceStencilOp;
}

/** Заливка/дороги видны только там, где маска плиты = 1. */
export function testPlateMask(material: THREE.Material): void {
  material.stencilWrite = true;
  material.stencilRef = PLATE_STENCIL_REF;
  material.stencilWriteMask = 0xff;
  material.stencilFuncMask = 0xff;
  material.stencilFunc = THREE.EqualStencilFunc;
  material.stencilFail = THREE.KeepStencilOp;
  material.stencilZFail = THREE.KeepStencilOp;
  material.stencilZPass = THREE.KeepStencilOp;
}

/**
 * Внешняя земля: далеко за плитой, чтобы кадр не обрывался. Плоскость лежит на
 * y=0 и опускается вниз по низу торца (paperLevelFor) — иначе под торцом
 * видна щель на толщину плиты. Размер — с запасом на контур города 73×90 км:
 * при 60 км бумага кончалась раньше южной кромки плиты.
 */
export function createGround(land: string = TOKENS.land): THREE.Mesh {
  const geometry = new THREE.PlaneGeometry(240_000, 240_000, 1, 1);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, createAreaMaterial(land));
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
// Маячок у угла: сколько метров hazard-отрезка осталось от начала и от конца
// ребра. Считано на CPU по контуру (маячок идёт от угла вдоль обхода и может
// перекрывать несколько рёбер), поэтому в шейдере нет ни долей, ни зажимов.
attribute float aTake0;
attribute float aTake1;

varying float vU;
varying float vV;
varying float vSide;
varying float vTake0;
varying float vTake1;

void main() {
  vU = aU;
  vV = aV;
  vSide = aSide;
  vTake0 = aTake0;
  vTake1 = aTake1;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SIDE_FRAGMENT = /* glsl */ `
uniform vec3 uBase;
uniform vec3 uHazard;
uniform float uPeriod;
uniform float uBand;
uniform float uDim;

varying float vU;
varying float vV;
varying float vSide;
varying float vTake0;
varying float vTake1;

vec3 toSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  // Маячок — отрезок у угла: границы приходят из aTake0/aTake1 (метры).
  float beacon = max(step(vU, vTake0 - 0.001), step(vSide - vU, vTake1 - 0.001));
  // 45°-полосы; на дальнем LOD период 3 м < 1 px, поэтому край полосы
  // сглаживаем по производной — иначе hazard превращается в шум пикселей.
  float coord = (vU + vV) / uPeriod;
  float aa = max(fwidth(coord), 0.0001);
  float stripe = smoothstep(uBand / uPeriod - aa, uBand / uPeriod + aa, fract(coord));
  float hazard = beacon * stripe;
  vec3 color = mix(uBase, uHazard, hazard);
  // Торец не освещается (unlit): ночью его гасит тот же множитель, что и
  // остальную unlit-обвязку плиты, иначе hazard остаётся дневным пятном.
  gl_FragColor = vec4(toSrgb(color * uDim), 1.0);
}
`;

/** Числа плиты: геометрия, площадь верхней грани, углы и hazard-разметка. */
export type PlateStats = {
  /** Сколько колец принято (основной контур + эксклавы). */
  rings: number;
  /** Точек во всех кольцах. */
  points: number;
  edges: number;
  /** Верх: индексированные вершины и треугольники триангуляции. */
  topVertices: number;
  topTriangles: number;
  /** Торцы: 6 вершин / 2 треугольника на ребро. */
  sideVertices: number;
  sideTriangles: number;
  /** Светлая кромка: 6 вершин / 2 треугольника на ребро. */
  rimVertices: number;
  rimTriangles: number;
  lineSegments: number;
  /** Площадь верхней грани, м² (сумма площадей треугольников). */
  areaM2: number;
  /** Площадь каждого кольца отдельно, м²: [0] — основной ринг, дальше эксклавы. */
  ringAreaM2: number[];
  /** Границы каждого кольца: [0] — основной ринг, дальше эксклавы. */
  ringBounds: PlateBounds[];
  /** Углы контура: поворот > 25° и локальный максимум в окне ±1200 м. */
  corners: number;
  /** Маячков поставлено: по одному от каждого угла вдоль каждого из двух рёбер. */
  beacons: number;
  /** Сколько метров контура занято hazard-маячками. */
  hazardM: number;
  perimeterM: number;
  thickness: number;
  bounds: PlateBounds;
};

export type PlateHandle = {
  group: THREE.Group;
  top: THREE.Mesh;
  sides: THREE.Mesh;
  rim: THREE.Mesh;
  line: LineSegments2;
  /**
   * Кольца контура в метрах сцены и толщина торца в метрах; геометрия
   * пересобирается без аллокаций (массивы преаллоцированы под число точек).
   */
  update: (rings: PlateRings, thickness: number) => void;
  /** Толщина торца сейчас, м. */
  thickness: () => number;
  /** Числа геометрии и hazard-разметки (отчёт/проверки). */
  stats: () => PlateStats;
  /**
   * Засветка unlit-обвязки (0…1): торец hazard, светлая кромка и её линия.
   * 1 — дневной вид по умолчанию; ночью `lightingFor().exposure`.
   */
  setExposure: (value: number) => void;
  setResolution: (width: number, height: number) => void;
  dispose: () => void;
};

export function createPlate(land: string = TOKENS.land): PlateHandle {
  const group = new THREE.Group();
  group.name = "plate";

  /* верх: земля на уровне плиты — триангуляция контура (кольца) */
  const topGeometry = new THREE.BufferGeometry();
  const topMaterial = createAreaMaterial(land);
  // Верх плиты — источник контурной маски для заливок и дорог (см. выше).
  writePlateMask(topMaterial);
  const top = new THREE.Mesh(topGeometry, topMaterial);
  top.name = "plate-top";
  top.receiveShadow = true;
  top.renderOrder = 0;
  top.frustumCulled = false;

  /* торцы: hazard 45° в шейдере, по кваду на ребро кольца */
  const sideGeometry = new THREE.BufferGeometry();
  const sideMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uBase: { value: new THREE.Color(TOKENS.plinth) },
      uHazard: { value: new THREE.Color(TOKENS.hazard) },
      uPeriod: { value: PLATE.hazardPeriod },
      uBand: { value: PLATE.hazardBand },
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

  /* светлая кромка сверху: полоса вдоль контура внутрь на rimWidth + линия */
  const rimGeometry = new THREE.BufferGeometry();
  const rimMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(TOKENS.rim), side: THREE.DoubleSide });
  const rim = new THREE.Mesh(rimGeometry, rimMaterial);
  rim.name = "plate-rim";
  rim.frustumCulled = false;
  rim.renderOrder = 1;

  const lineGeometry = new LineSegmentsGeometry();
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

  /** Кольцо, подготовленное к сборке: точки, рёбра, углы, внутренние нормали. */
  type PlateShape = {
    points: [number, number][];
    /** Длины рёбер: ребро i — points[i] → points[(i + 1) % n]. */
    lengths: Float64Array;
    /** Внутренняя нормаль ребра в плоскости xz (ед. вектор), 2 числа на ребро. */
    inward: Float64Array;
    /** Индексы углов: поворот > cornerDeg и локальный максимум в окне. */
    corners: number[];
    perimeter: number;
  };

  let shapeRings: PlateRings | null = null;
  let shapes: PlateShape[] = [];
  /** Смещения колец в общих массивах вершин. */
  let offsets: number[] = [];
  let totalPoints = 0;
  let topTriangles = 0;
  /** Площадь верхней грани, м²: сумма площадей треугольников триангуляции. */
  let areaM2 = 0;
  /** Площадь по кольцам: [0] — основной ринг, дальше эксклавы. */
  let ringAreaM2: number[] = [];
  /** Границы по кольцам — для отчёта об эксклавах. */
  let ringBounds: PlateBounds[] = [];
  let cornersTotal = 0;
  let beacons = 0;
  let hazardM = 0;
  let bounds = plateBoundsOf([]);
  /** Остаток hazard-отрезка от вершины вперёд/назад по обходу, м. */
  let coverageF = new Float64Array(0);
  let coverageB = new Float64Array(0);

  let sidePositions = new Float32Array(0);
  let sideU = new Float32Array(0);
  let sideV = new Float32Array(0);
  let sideSide = new Float32Array(0);
  let sideTake0 = new Float32Array(0);
  let sideTake1 = new Float32Array(0);

  const angleBetween = (ax: number, az: number, bx: number, bz: number): number => {
    const la = Math.hypot(ax, az) || 1;
    const lb = Math.hypot(bx, bz) || 1;
    const cos = Math.min(1, Math.max(-1, (ax * bx + az * bz) / (la * lb)));
    return (Math.acos(cos) * 180) / Math.PI;
  };

  /**
   * Угол — только локальный максимум поворота в окне cornerWindow метров.
   * У упрощённого контура города поворот > 25° есть почти на каждой вершине
   * (1749 из 2288), и без этого фильтра маячки вставали бы на каждое ребро.
   */
  const isTurnLocalMax = (turns: Float64Array, lengths: Float64Array, index: number): boolean => {
    const n = turns.length;
    if (n < 3) return false;
    const turn = turns[index];
    let acc = 0;
    let i = index;
    while (acc <= PLATE.cornerWindow) {
      const prev = (i - 1 + n) % n;
      acc += lengths[prev];
      i = prev;
      if (i === index) break;
      if (turns[i] > turn) return false;
    }
    acc = 0;
    i = index;
    while (acc <= PLATE.cornerWindow) {
      acc += lengths[i];
      i = (i + 1) % n;
      if (i === index) break;
      if (turns[i] > turn) return false;
    }
    return true;
  };

  /** Кольцо без повторов подряд и без замыкающей точки. */
  const normalizeRing = (ring: Ring): [number, number][] => {
    const points: [number, number][] = [];
    for (const [x, z] of ring) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const last = points.length > 0 ? points[points.length - 1] : null;
      if (last && Math.abs(last[0] - x) < 1e-6 && Math.abs(last[1] - z) < 1e-6) continue;
      points.push([x, z]);
    }
    if (points.length > 1) {
      const first = points[0];
      const last = points[points.length - 1];
      if (Math.abs(first[0] - last[0]) < 1e-6 && Math.abs(first[1] - last[1]) < 1e-6) points.pop();
    }
    return points;
  };

  const buildShape = (ring: Ring): PlateShape | null => {
    const points = normalizeRing(ring);
    const n = points.length;
    if (n < 3) return null;
    const lengths = new Float64Array(n);
    let perimeter = 0;
    for (let i = 0; i < n; i++) {
      const [x0, z0] = points[i];
      const [x1, z1] = points[(i + 1) % n];
      lengths[i] = Math.hypot(x1 - x0, z1 - z0);
      perimeter += lengths[i];
    }
    // Внутренняя нормаль ребра. Знак площади говорит, по какую сторону обхода
    // лежит нутро контура: для обхода по часовой (signed < 0) это (dz, −dx).
    const signed = ringSignedArea(points);
    const sign = signed < 0 ? 1 : -1;
    const inward = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      const [x0, z0] = points[i];
      const [x1, z1] = points[(i + 1) % n];
      const len = lengths[i] || 1;
      const dx = (x1 - x0) / len;
      const dz = (z1 - z0) / len;
      inward[i * 2] = dz * sign;
      inward[i * 2 + 1] = -dx * sign;
    }
    const turns = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = points[i];
      const prev = points[(i - 1 + n) % n];
      const next = points[(i + 1) % n];
      turns[i] = angleBetween(p[0] - prev[0], p[1] - prev[1], next[0] - p[0], next[1] - p[1]);
    }
    const corners: number[] = [];
    for (let i = 0; i < n; i++) {
      if (turns[i] <= PLATE.cornerDeg) continue;
      if (!isTurnLocalMax(turns, lengths, i)) continue;
      corners.push(i);
    }
    return { points, lengths, inward, corners, perimeter };
  };

  /** Расстояние вдоль кольца вперёд от вершины from до вершины to, м. */
  const arcBetween = (shape: PlateShape, from: number, to: number): number => {
    const n = shape.points.length;
    let total = 0;
    let i = from;
    for (let guard = 0; guard < n; guard++) {
      if (i === to) break;
      total += shape.lengths[i];
      i = (i + 1) % n;
    }
    return total;
  };

  /** Преаллокация под число точек колец: размеры известны после rebuild. */
  const allocateSides = () => {
    const count = totalPoints * 6;
    sidePositions = new Float32Array(count * 3);
    sideU = new Float32Array(count);
    sideV = new Float32Array(count);
    sideSide = new Float32Array(count);
    sideTake0 = new Float32Array(count);
    sideTake1 = new Float32Array(count);
    sideGeometry.setAttribute("position", new THREE.BufferAttribute(sidePositions, 3));
    sideGeometry.setAttribute("aU", new THREE.BufferAttribute(sideU, 1));
    sideGeometry.setAttribute("aV", new THREE.BufferAttribute(sideV, 1));
    sideGeometry.setAttribute("aSide", new THREE.BufferAttribute(sideSide, 1));
    sideGeometry.setAttribute("aTake0", new THREE.BufferAttribute(sideTake0, 1));
    sideGeometry.setAttribute("aTake1", new THREE.BufferAttribute(sideTake1, 1));
  };

  /** Верх: триангуляция каждого кольца (ShapeUtils умеет дырки — на будущее). */
  const buildTop = () => {
    const positions = new Float32Array(totalPoints * 3);
    const normals = new Float32Array(totalPoints * 3);
    const index: number[] = [];
    areaM2 = 0;
    ringAreaM2 = [];
    let base = 0;
    for (const shape of shapes) {
      const { points } = shape;
      let ringArea = 0;
      for (let i = 0; i < points.length; i++) {
        const slot = (base + i) * 3;
        positions[slot] = points[i][0];
        positions[slot + 1] = LEVELS.plateTop;
        positions[slot + 2] = points[i][1];
        normals[slot + 1] = 1;
      }
      const contour = points.map(([x, z]) => new THREE.Vector2(x, z));
      let faces: number[][] = [];
      try {
        faces = THREE.ShapeUtils.triangulateShape(contour, []);
      } catch {
        faces = [];
      }
      for (const face of faces) {
        const [ia, ib, ic] = face;
        const a = contour[ia];
        const b = contour[ib];
        const c = contour[ic];
        if (!a || !b || !c) continue;
        // Вершины против часовой, если смотреть СВЕРХУ: иначе DoubleSide
        // разворачивает нормаль вниз и солнце перестаёт её освещать
        // (проверено пикселем: земля давала ровно hemi/π вместо токена).
        const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        if (cross > 0) {
          index.push(base + ia, base + ic, base + ib);
        } else {
          index.push(base + ia, base + ib, base + ic);
        }
        areaM2 += Math.abs(cross) / 2;
        ringArea += Math.abs(cross) / 2;
      }
      ringAreaM2.push(ringArea);
      base += points.length;
    }
    topTriangles = index.length / 3;
    topGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    topGeometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    topGeometry.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
    topGeometry.computeBoundingSphere();
  };

  /** Светлая кромка: полоса вдоль каждого ребра, внутрь на rimWidth. */
  const buildRim = () => {
    const positions = new Float32Array(totalPoints * 6 * 3);
    let v = 0;
    for (const shape of shapes) {
      const { points, inward } = shape;
      const n = points.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const nx = inward[i * 2] * PLATE.rimWidth;
        const nz = inward[i * 2 + 1] * PLATE.rimWidth;
        const [x0, z0] = points[i];
        const [x1, z1] = points[j];
        const quad: [number, number, number][] = [
          [x0, LEVELS.rim, z0],
          [x1, LEVELS.rim, z1],
          [x1 + nx, LEVELS.rim, z1 + nz],
          [x0, LEVELS.rim, z0],
          [x1 + nx, LEVELS.rim, z1 + nz],
          [x0 + nx, LEVELS.rim, z0 + nz],
        ];
        for (const point of quad) {
          positions[v * 3] = point[0];
          positions[v * 3 + 1] = point[1];
          positions[v * 3 + 2] = point[2];
          v++;
        }
      }
    }
    rimGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    rimGeometry.computeBoundingSphere();
  };

  /** Линия кромки — отрезок на каждое ребро контура (в экранных px). */
  const buildLine = () => {
    const positions = new Float32Array(totalPoints * 6);
    let o = 0;
    for (const shape of shapes) {
      const { points } = shape;
      const n = points.length;
      for (let i = 0; i < n; i++) {
        const [x0, z0] = points[i];
        const [x1, z1] = points[(i + 1) % n];
        positions[o++] = x0;
        positions[o++] = LEVELS.rimLine;
        positions[o++] = z0;
        positions[o++] = x1;
        positions[o++] = LEVELS.rimLine;
        positions[o++] = z1;
      }
    }
    lineGeometry.setPositions(positions);
  };

  const rebuild = (rings: PlateRings) => {
    shapeRings = rings;
    shapes = [];
    for (const ring of rings) {
      const shape = buildShape(ring);
      if (shape) shapes.push(shape);
    }
    offsets = [];
    totalPoints = 0;
    for (const shape of shapes) {
      offsets.push(totalPoints);
      totalPoints += shape.points.length;
    }
    bounds = plateBoundsOf(rings);
    ringBounds = shapes.map((shape) => plateBoundsOf([shape.points]));
    coverageF = new Float64Array(totalPoints);
    coverageB = new Float64Array(totalPoints);
    allocateSides();
    buildTop();
    buildRim();
    buildLine();
  };

  /**
   * Маячки: от каждого угла вдоль обхода в обе стороны на beaconShare × торец,
   * но не длиннее 45 % промежутка до соседнего угла — «не больше 2 маячков на
   * ребро» выполняется по построению (в массивах — остаток от каждого конца).
   */
  const computeBeacons = (thickness: number) => {
    const beacon = Math.min(PLATE.hazardMax, Math.max(PLATE.hazardMin, thickness * PLATE.beaconShare));
    beacons = 0;
    hazardM = 0;
    cornersTotal = 0;
    for (let r = 0; r < shapes.length; r++) {
      const shape = shapes[r];
      const offset = offsets[r];
      const n = shape.points.length;
      coverageF.fill(0, offset, offset + n);
      coverageB.fill(0, offset, offset + n);
      const corners = shape.corners;
      cornersTotal += corners.length;
      for (let ci = 0; ci < corners.length; ci++) {
        const at = corners[ci];
        const next = corners[(ci + 1) % corners.length];
        const prev = corners[(ci - 1 + corners.length) % corners.length];
        const gapNext = corners.length > 1 ? arcBetween(shape, at, next) : shape.perimeter;
        const gapPrev = corners.length > 1 ? arcBetween(shape, prev, at) : shape.perimeter;
        const fwd = Math.min(beacon, gapNext * 0.45);
        const bwd = Math.min(beacon, gapPrev * 0.45);
        if (fwd > 0) {
          beacons++;
          let acc = 0;
          let v = at;
          for (let guard = 0; guard < n; guard++) {
            const left = fwd - acc;
            if (left <= 0) break;
            coverageF[offset + v] = Math.max(coverageF[offset + v], left);
            acc += shape.lengths[v];
            v = (v + 1) % n;
            if (v === at) break;
          }
        }
        if (bwd > 0) {
          beacons++;
          let acc = 0;
          let v = at;
          for (let guard = 0; guard < n; guard++) {
            const left = bwd - acc;
            if (left <= 0) break;
            coverageB[offset + v] = Math.max(coverageB[offset + v], left);
            acc += shape.lengths[(v - 1 + n) % n];
            v = (v - 1 + n) % n;
            if (v === at) break;
          }
        }
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const len = shape.lengths[i];
        const start = Math.min(len, coverageF[offset + i]);
        const end = Math.min(len, coverageB[offset + j]);
        hazardM += Math.min(len, start + end);
      }
    }
  };

  /** Торцы: квад на ребро, UV в метрах, чтобы 45° были честными. */
  const fillSides = (thickness: number) => {
    const y = LEVELS.plateTop;
    const bottom = y - thickness;
    const order = [0, 3, 2, 0, 2, 1]; // низ-лево → верх → низ-право
    let v = 0;
    for (let r = 0; r < shapes.length; r++) {
      const shape = shapes[r];
      const offset = offsets[r];
      const n = shape.points.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const [x0, z0] = shape.points[i];
        const [x1, z1] = shape.points[j];
        const len = shape.lengths[i];
        const take0 = coverageF[offset + i];
        const take1 = coverageB[offset + j];
        const corners: [number, number, number][] = [
          [x0, bottom, z0],
          [x1, bottom, z1],
          [x1, y, z1],
          [x0, y, z0],
        ];
        const u = [0, len, len, 0];
        const vv = [thickness, thickness, 0, 0];
        for (let k = 0; k < 6; k++) {
          const corner = corners[order[k]];
          sidePositions[v * 3] = corner[0];
          sidePositions[v * 3 + 1] = corner[1];
          sidePositions[v * 3 + 2] = corner[2];
          sideU[v] = u[order[k]];
          sideV[v] = vv[order[k]];
          sideSide[v] = len;
          sideTake0[v] = take0;
          sideTake1[v] = take1;
          v++;
        }
      }
    }
  };

  const update = (rings: PlateRings, thickness: number) => {
    if (rings !== shapeRings) rebuild(rings);
    currentThickness = thickness;
    // Hazard: период полос едет вместе с толщиной торца, иначе на 600 м мелкая
    // полоса 3 м — доли пикселя и торец становится ровным серым.
    const period = hazardPeriodFor(thickness);
    sideMaterial.uniforms.uPeriod.value = period;
    sideMaterial.uniforms.uBand.value = period * (PLATE.hazardBand / PLATE.hazardPeriod);
    if (totalPoints === 0) return;
    computeBeacons(thickness);
    fillSides(thickness);
    for (const name of ["position", "aU", "aV", "aSide", "aTake0", "aTake1"]) {
      const attribute = sideGeometry.getAttribute(name);
      attribute.needsUpdate = true;
    }
    sideGeometry.computeBoundingSphere();
  };

  update([[[-100, -100], [100, -100], [100, 100], [-100, 100]]], PLATE.thickness);

  const handle: PlateHandle = {
    group,
    top,
    sides: sidesMesh,
    rim,
    line,
    update,
    thickness: () => currentThickness,
    stats: () => ({
      rings: shapes.length,
      points: totalPoints,
      edges: totalPoints,
      topVertices: totalPoints,
      topTriangles,
      sideVertices: totalPoints * 6,
      sideTriangles: totalPoints * 2,
      rimVertices: totalPoints * 6,
      rimTriangles: totalPoints * 2,
      lineSegments: totalPoints,
      areaM2,
      ringAreaM2,
      ringBounds,
      corners: cornersTotal,
      beacons,
      hazardM,
      perimeterM: shapes.reduce((sum, shape) => sum + shape.perimeter, 0),
      thickness: currentThickness,
      bounds,
    }),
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
  // Числа плиты из сцены: debug.scene.getObjectByName("plate").userData.plate
  // (отчёт/проверки), контракт сцены при этом не меняется.
  group.userData.plate = handle;
  return handle;
}
