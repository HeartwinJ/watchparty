import { useEffect, useState } from "react";

/**
 * Whether a page may set the volume here. iPhones and iPads leave it to the device's buttons (muting does work): the
 * element's volume goes back to 1, on newer versions only a tick after it was set. Checked on a video of its own, once
 * `active`.
 */
export function useCanSetVolume(active: boolean): boolean {
  const [can, setCan] = useState(true);
  useEffect(() => {
    if (!active) {
      return;
    }
    const probe = document.createElement("video");
    probe.volume = 0.5;
    const id = window.setTimeout(() => setCan(probe.volume === 0.5), 0);
    return () => window.clearTimeout(id);
  }, [active]);
  return can;
}
