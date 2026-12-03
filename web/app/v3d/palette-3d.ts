/**
 * Превью вариантов палитры в 3D-сцене — тот же query, что у 2D:
 * `?palette=mono|roles|clair|clair2|roleskeep` (см. `web/app/v2/app/palette-v2.ts`).
 *
 * Без параметра палитра ровно прежняя: земля/вода/зелень — токены `terrain.ts`,
 * стены и крыши — палитра Фазы 0 по хешу id (`geometry.ts`, `styleFor`). Поэтому
 * дефолтный кадр не меняется ни на пиксель, а вариант только подменяет краски.
 *
 * Значения — те же, что в 2D-вариантах (CANON.md §II.1/§II.2): подложка и вода
 * совпадают, стены/крыши становятся ОДНИМ тоном на весь город (плоская модель,
 * ступени индекса город не раскрашивают). Дороги во всех вариантах `#FFFFFF` —
 * это уже дефолтный токен полотна, кайма остаётся прежней.
 *
 * Новая логика живёт здесь, в `scene3d.ts` — только проброс палитры в места
 * создания материалов (земля, плита, зелень/вода, краска домов, фон).
 */

import * as THREE from "three";
import { TOKENS } from "./terrain";
import { ROAD_COLORS } from "./roads";
import type { Building } from "./tiles";
import type { Style } from "./geometry";

export type V3dPaletteVariant = "mono" | "roles" | "clair" | "clair2" | "roleskeep";

export type V3dPalette = {
  land: string;
  water: string;
  green: string;
  /** `null` — палитра Фазы 0 по хешу id (утверждённый кадр). */
  wall: string | null;
  roof: string | null;
  /** Полотно дорог. */
  road: string;
  /** Кайма дорог (значение для будущего рендера; сейчас геометрия — токен). */
  casing: string;
};

/** Дефолт — строго текущие значения сцены (без `?palette=`). */
const DEFAULT_PALETTE: V3dPalette = {
  land: TOKENS.land,
  water: TOKENS.water,
  green: TOKENS.green,
  wall: null,
  roof: null,
  road: ROAD_COLORS.body,
  casing: ROAD_COLORS.casing,
};

/**
 * Краски вариантов: подложка/вода/зелень — как в 2D, стены и крыши — один тон
 * на город. Кислота/метро/красное 3D-сцена не красит этими ролями, поэтому в
 * таблице только поверхность плиты, заливки и объём домов.
 */
export const V3D_VARIANTS: Record<V3dPaletteVariant, V3dPalette> = {
  mono: {
    land: "#F2F1EC",
    water: "#DCDAD3",
    green: "#E1E0D8",
    wall: "#E8E6DF",
    roof: "#F1EFE9",
    road: "#FFFFFF",
    casing: ROAD_COLORS.casing,
  },
  roles: {
    land: "#F2F1EC",
    water: "#2BC0D8",
    green: "#AFC7BC",
    wall: "#E8E6DF",
    roof: "#F1EFE9",
    road: "#FFFFFF",
    casing: ROAD_COLORS.casing,
  },
  clair: {
    land: "#F2F1EC",
    water: "#AEBABC",
    green: "#C3CEC0",
    // Канонная линия §II.2 — тёмные массы домов против бумажного поля.
    wall: "#2E2E30",
    roof: "#3B3C39",
    road: "#FFFFFF",
    casing: ROAD_COLORS.casing,
  },
  clair2: {
    land: "#F2F1EC",
    water: "#AEBABC",
    green: "#C3CEC0",
    // Мягкий клайр: те же тихие подложки, дома — тёплые серые массы.
    wall: "#D6D3CA",
    roof: "#E7E4DC",
    road: "#FFFFFF",
    casing: ROAD_COLORS.casing,
  },
  /**
   * B как надстройка над текущим: меняются только парки, вода, земля и дороги,
   * дома — ровно дефолт (стены/крыши по хешу id, ступени балла не подменяем).
   * Это не «плоский» roles: там дома один тон, здесь градация сохраняется.
   */
  roleskeep: {
    land: "#F2F1EC",
    water: "#2BC0D8",
    green: "#AFC7BC",
    wall: null,
    roof: null,
    road: "#FFFFFF",
    casing: "#8A8D88",
  },
};

/** `?palette=`; пустое/чужое значение — `null` (текущий вид). */
export function readV3dPaletteVariant(search: string): V3dPaletteVariant | null {
  const raw = new URLSearchParams(search).get("palette");
  return raw === "mono" ||
    raw === "roles" ||
    raw === "clair" ||
    raw === "clair2" ||
    raw === "roleskeep"
    ? raw
    : null;
}

/** Краски варианта; `null` — дефолтные токены и палитра по хешу id. */
export function v3dPalette(variant: V3dPaletteVariant | null): V3dPalette {
  return variant === null ? DEFAULT_PALETTE : V3D_VARIANTS[variant];
}

/**
 * Резолвер краски домов для `TileGeometryBuilder`: у варианта все стены и
 * крыши — один тон, у дефолта — `null` (сборщик берёт `styleFor(id)` как был).
 */
export function v3dPaintFor(
  palette: V3dPalette,
): ((building: Building) => Style) | null {
  if (palette.wall === null || palette.roof === null) return null;
  const wall = new THREE.Color(palette.wall);
  const roof = new THREE.Color(palette.roof);
  return () => ({ wall, roof });
}
