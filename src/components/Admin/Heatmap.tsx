import { formatDuration, type Heatmap as HeatmapData } from "../../utils/admin";
import styles from "./Admin.module.css";

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** The busiest cell: "Fri 21:00", or null when nobody was around */
export function busiest(data: HeatmapData): string | null {
  let best = { d: -1, h: -1, v: 0 };
  data.forEach((row, d) =>
    row.forEach((v, h) => {
      if (v > best.v) {
        best = { d, h, v };
      }
    }),
  );
  return best.d < 0 ? null : `${WEEKDAYS[best.d]} ${hourLabel(best.h)}`;
}

/**
 * When people are in rooms: weekdays (Monday first) × hours in this browser's time zone, copper by person-hours.
 * Each cell has a title with its value; a visually hidden table carries the same numbers for screen readers.
 */
export const Heatmap = ({ data }: { data: HeatmapData }) => {
  const max = Math.max(0, ...data.flat());
  const peak = busiest(data);
  return (
    <figure className={styles.heat}>
      <div className={styles.chartHead}>
        <span>When people are around</span>
        <span className={styles.chartValue}>
          {peak ? `Busiest: ${peak}` : "Nobody yet"}
        </span>
      </div>
      <div className={styles.heatGrid} aria-hidden="true">
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className={styles.heatHour}>
            {h % 3 === 0 ? h : ""}
          </span>
        ))}
        {data.map((row, d) => (
          <div key={d} className={styles.heatRow}>
            <span className={styles.heatDay}>{WEEKDAYS[d]}</span>
            {row.map((v, h) => (
              <span
                key={h}
                className={styles.heatCell}
                title={`${WEEKDAYS[d]} ${hourLabel(h)}: ${formatDuration(v)}`}
                style={{
                  ["--heat" as string]: max > 0 ? String(v / max) : "0",
                }}
              />
            ))}
          </div>
        ))}
      </div>
      <div className={styles.srOnly}>
        <table>
          <caption>Person-hours in rooms by weekday and hour</caption>
          <thead>
            <tr>
              <th>Day</th>
              {Array.from({ length: 24 }, (_, h) => (
                <th key={h}>{hourLabel(h)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((row, d) => (
              <tr key={d}>
                <th>{WEEKDAYS[d]}</th>
                {row.map((v, h) => (
                  <td key={h}>{formatDuration(v)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
};
