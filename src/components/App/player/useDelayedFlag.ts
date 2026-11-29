import { useEffect, useState } from "react";

/**
 * `flag`, but it only turns on after it has stayed on for `delayMs` (and turns off at once), so a short blip never
 * shows. Used for the buffering spinner: a stall that clears within the delay doesn't flash it.
 */
export function useDelayedFlag(flag: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!flag) {
      setShown(false);
      return;
    }
    const id = window.setTimeout(() => setShown(true), delayMs);
    return () => window.clearTimeout(id);
  }, [flag, delayMs]);
  return flag && shown;
}
