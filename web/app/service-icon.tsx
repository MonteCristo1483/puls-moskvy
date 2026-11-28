import { SERVICE_PATHS } from "./icons";
import type { ServiceIconKey } from "./icons";

/**
 * D2: единственный способ рисовать служебные иконки (поиск, закрытие,
 * шевроны, галочка, предупреждение) — геометрия живёт в `SERVICE_PATHS`.
 *
 * `size` и `stroke` задаются в CSS px: толщина пересчитывается из viewBox
 * 24×24, поэтому один и тот же путь выглядит одинаково на 11 и на 16 px.
 */
export default function ServiceIcon({
  name,
  size,
  stroke = 2,
  className,
}: {
  name: ServiceIconKey;
  size: number;
  /** Желаемая толщина штриха в CSS px. */
  stroke?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={(stroke * 24) / size}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d={SERVICE_PATHS[name]} />
    </svg>
  );
}
