import { useState } from "react";
import styles from "./Admin.module.css";

export interface Bar {
  /** Shown in the tooltip and the table ("Dec 2") */
  label: string;
  value: number;
}

/**
 * A small single-series bar chart (inline SVG, no dependency): one copper bar per day, rounded tops anchored to the
 * baseline, a 2px gap between bars, the max value as the only gridline label, a hover/focus tooltip per bar and a
 * visually hidden table for screen readers.
 */
export const BarChart = ({
  bars,
  format,
  label,
  height = 120,
}: {
  bars: Bar[];
  format: (value: number) => string;
  /** What the chart shows, e.g. "Watch hours per day" */
  label: string;
  height?: number;
}) => {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(0, ...bars.map((b) => b.value));
  const slot = 12;
  const gap = bars.length > 60 ? 1 : 2;
  const width = Math.max(1, bars.length) * slot;
  const radius = Math.min(4, (slot - gap) / 2);
  const shown = active === null ? null : bars[active];
  return (
    <figure className={styles.chart}>
      <div className={styles.chartHead}>
        <span>{label}</span>
        <span className={styles.chartValue} aria-live="polite">
          {shown
            ? `${shown.label}: ${format(shown.value)}`
            : `Max ${format(max)}`}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className={styles.chartSvg}
        style={{ height }}
        aria-hidden="true"
        onMouseLeave={() => setActive(null)}
      >
        <line
          x1={0}
          x2={width}
          y1={height - 0.5}
          y2={height - 0.5}
          className={styles.chartBaseline}
        />
        {bars.map((bar, i) => {
          const h = max > 0 ? (bar.value / max) * (height - 4) : 0;
          const x = i * slot + gap / 2;
          const w = slot - gap;
          const r = Math.min(radius, h);
          const y = height - h;
          return (
            <g key={bar.label + i} onMouseEnter={() => setActive(i)}>
              {/* Hit target: the whole column, bigger than the bar */}
              <rect
                x={i * slot}
                y={0}
                width={slot}
                height={height}
                fill="transparent"
              />
              {h > 0 && (
                <path
                  className={
                    active === i ? styles.chartBarActive : styles.chartBar
                  }
                  d={`M${x},${height} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${height} Z`}
                />
              )}
            </g>
          );
        })}
      </svg>
      {bars.length > 0 && (
        <div className={styles.chartAxis} aria-hidden="true">
          <span>{bars[0].label}</span>
          <span>{bars[bars.length - 1].label}</span>
        </div>
      )}
      <div className={styles.srOnly}>
        <table>
          <caption>{label}</caption>
          <tbody>
            {bars.map((bar, i) => (
              <tr key={bar.label + i}>
                <th scope="row">{bar.label}</th>
                <td>{format(bar.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
};
