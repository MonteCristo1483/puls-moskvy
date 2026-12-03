import type { Metadata, Viewport } from "next";
import "./design/skin-v2.css";
// Порядок важен: стили MapLibre идут ДО app.css (тот же порядок, что на
// /v2/app/): движок вешает на контейнер `.maplibregl-map` (position: relative),
// и при обратном порядке он перебивал бы наш `position: absolute` у сцены.
import "maplibre-gl/dist/maplibre-gl.css";
import "./v2/app/app.css";
import AppScreen from "./v2/app/AppScreen";

// Корень `/` — продукт v2 (структура «4 острова») с 3D-сценой по умолчанию.
// v1 (`./map.tsx`, `./map/**`) остаётся в репозитории как источник фич, но
// больше не маршрут первого экрана. Страница — server component, как и
// `/v2/app/`: клиентская логика живёт внутри `AppScreen`.
export const metadata: Metadata = {
  title: "Пульс Москвы — что сейчас в городе",
  description:
    "Пульс Москвы — что сейчас в городе: погода и ветер, школы, транспорт, парки и жизнь районов по открытым данным.",
};

// Своя theme-color: у v1 в корневом layout зелёная, на тёмном чроме v2 она врёт.
export const viewport: Viewport = {
  themeColor: "#0B0B0C",
  width: "device-width",
  initialScale: 1,
};

export default function Page() {
  return <AppScreen />;
}
