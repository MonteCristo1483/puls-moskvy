import type { Metadata, Viewport } from "next";
import V2MapScreen from "./MapScreen";
import "../../design/skin-v2.css";

// Маршрут прототипа: /v2/map/. Это кадр-решение для владельца, а не продукт,
// поэтому страница закрыта от индексации и не участвует в навигации v1.
export const metadata: Metadata = {
  title: "PULS-MSK · V2 · MAP PREVIEW",
  description:
    "Прототип карты v2: светлая чертёжная подложка, контуры 1 px, подписи-плашки, тёмный чром.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#0B0B0C",
  width: "device-width",
  initialScale: 1,
};

export default function V2MapPrototypePage() {
  return <V2MapScreen />;
}
