import { useId } from "react";
import { cn } from "@/lib/fintech-api";

export type SparklineTone = "accent" | "success" | "danger" | "warning";

const TONE_COLOR: Record<SparklineTone, string> = {
  accent: "var(--accent-primary)",
  success: "var(--success-text)",
  danger: "var(--danger-text)",
  warning: "var(--warning-text)",
};

const VIEW_WIDTH = 96;
const VIEW_HEIGHT = 28;
const PAD_Y = 3;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function SparklineSvg({
  data,
  tone = "accent",
  className,
}: {
  data: ReadonlyArray<number | null>;
  tone?: SparklineTone;
  className?: string;
}) {
  const clipId = useId();
  const strokeColor = TONE_COLOR[tone];

  const validPoints: Array<{ idx: number; value: number }> = [];
  for (let i = 0; i < data.length; i += 1) {
    const val = data[i];
    if (typeof val === "number" && Number.isFinite(val)) {
      validPoints.push({ idx: i, value: val });
    }
  }

  if (validPoints.length === 0) {
    return (
      <svg
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        className={cn("h-7 w-24 shrink-0", className)}
      >
        <line
          x1="0"
          y1={VIEW_HEIGHT - 6}
          x2={VIEW_WIDTH}
          y2={VIEW_HEIGHT - 6}
          stroke={strokeColor}
          strokeOpacity="0.22"
          strokeWidth="1.25"
          strokeDasharray="3 3"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    );
  }

  const maxIdx = Math.max(data.length - 1, 1);
  let minVal = validPoints[0]!.value;
  let maxVal = validPoints[0]!.value;
  for (const pt of validPoints) {
    if (pt.value < minVal) minVal = pt.value;
    if (pt.value > maxVal) maxVal = pt.value;
  }

  const span = maxVal - minVal;
  const usableHeight = VIEW_HEIGHT - PAD_Y * 2;

  const coords =
    validPoints.length === 1
      ? [
          { x: 0, y: VIEW_HEIGHT / 2 },
          { x: VIEW_WIDTH, y: VIEW_HEIGHT / 2 },
        ]
      : validPoints.map((pt) => {
          const x = round2((pt.idx / maxIdx) * VIEW_WIDTH);
          const ratio = span === 0 ? 0.5 : (pt.value - minVal) / span;
          const y = round2(VIEW_HEIGHT - PAD_Y - ratio * usableHeight);
          return { x, y };
        });

  const linePath = coords
    .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x},${pt.y}`)
    .join(" ");

  const firstX = coords[0]!.x;
  const lastX = coords[coords.length - 1]!.x;
  const areaPath = `${linePath} L${lastX},${VIEW_HEIGHT} L${firstX},${VIEW_HEIGHT} Z`;

  return (
    <svg
      viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className={cn("h-7 w-24 shrink-0 overflow-visible", className)}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x="0" y="0" width={VIEW_WIDTH} height={VIEW_HEIGHT} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <path d={areaPath} fill={strokeColor} fillOpacity="0.08" />
        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </g>
    </svg>
  );
}
