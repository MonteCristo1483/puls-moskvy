import type { Metadata, Viewport } from "next";
import "../../design/skin-v2.css";
// Порядок важен: стили MapLibre идут ДО app.css. Движок вешает на контейнер
// класс `.maplibregl-map` (position: relative), и при обратном порядке он
// перебивал бы наш `position: absolute` у сцены — канвас получал height: 0.
import "maplibre-gl/dist/maplibre-gl.css";
import "./app.css";
import AppScreen from "./AppScreen";

// Маршрут первого экрана v2 (структура A) на настоящем движке v1:
// /v2/app/. Экран ещё не продукт — он закрыт от индексации и не участвует
// в навигации v1; 132 e2e v1 живут на прежних маршрутах.
export const metadata: Metadata = {
  title: "PULS-MSK · V2 · APP",
  description:
    "Первый экран v2 «Пульса Москвы»: настоящая карта Москвы на движке v1, тёмный чром, слои, таймлайн и нижний лист карточки.",
  robots: { index: false, follow: false },
};

// Своя theme-color: у v1 в корневом layout зелёная, на тёмном чроме v2 она врёт.
export const viewport: Viewport = {
  themeColor: "#0B0B0C",
  width: "device-width",
  initialScale: 1,
};

export default function V2AppPage() {
  return <AppScreen />;
}
