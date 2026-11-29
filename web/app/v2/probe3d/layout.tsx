import type { Metadata } from "next";

// ── Проба 3D — служебный маршрут, не продукт ────────────────────────────────
//
// `/v2/probe3d/` и `/v2/probe3d/city/` — замеры Фаз 0–2 (Three.js, ортокамера,
// стриминг, LOD). Они попали в `main` вместе с документом по бюджету данных и
// теперь публикуются статическим экспортом, поэтому обязаны быть закрыты от
// индексации: это не страница продукта и она не должна попадать в выдачу.
// Страницы — клиентские компоненты, `metadata` из них не экспортируется,
// поэтому закрываем их общим layout'ом.
export const metadata: Metadata = {
  title: "PROBE 3D — служебный замер",
  robots: { index: false, follow: false, nocache: true },
};

export default function Probe3DLayout({ children }: { children: React.ReactNode }) {
  return children;
}
