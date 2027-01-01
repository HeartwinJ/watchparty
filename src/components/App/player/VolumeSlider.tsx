import styles from "./Player.module.css";

/** The viewer's own volume (0 while muted), in the control bar and in the phone's MoreMenu */
export function VolumeSlider(props: {
  volume: number;
  onChange: (volume: number) => void;
  className: string;
}) {
  const { volume } = props;
  return (
    <input
      type="range"
      className={`${styles.range} ${props.className}`}
      min={0}
      max={1}
      step={0.05}
      value={volume}
      aria-label="Volume"
      aria-valuetext={`${Math.round(volume * 100)}%`}
      style={{ "--pct": `${volume * 100}%` } as React.CSSProperties}
      onChange={(e) => props.onChange(Number(e.target.value))}
    />
  );
}
