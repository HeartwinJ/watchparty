import type Hls from "hls.js";
import type { MediaPlayerClass } from "dashjs";

// hls.js (.m3u8) and dash.js (.mpd) play into the room's <video>. Only one of them runs at a time, and it has to be
// stopped before anything else is loaded: otherwise it keeps fetching the old live stream and reports the next video
// as live. Every start gets its own player, so the next room page never gets one that belongs to the last page.

let generation = 0;
let active: Hls | MediaPlayerClass | null = null;

/** Stops the running stream player, or one that is still loading its library */
export function stopStream() {
  generation++;
  const player = active;
  active = null;
  try {
    player?.destroy();
  } catch (e) {
    console.warn("couldn't stop the stream player", e);
  }
}

/**
 * Plays an HLS stream; `onLive` hears whether it's live. False when something else was loaded while the library was
 * still loading: the caller must leave the video alone then.
 */
export async function playHls(
  video: HTMLMediaElement,
  src: string,
  onLive: (isLive: boolean) => void,
): Promise<boolean> {
  stopStream();
  const mine = generation;
  const { default: HlsClass } = await import("hls.js");
  if (mine !== generation) {
    return false;
  }
  const hls = new HlsClass();
  active = hls;
  hls.on(HlsClass.Events.LEVEL_LOADED, (_, data) => {
    if (active === hls) {
      console.log("HLS level loaded: isLive %s", data.details.live);
      onLive(data.details.live);
    }
  });
  hls.loadSource(src);
  hls.attachMedia(video);
  return true;
}

/** The same for a DASH stream */
export async function playDash(
  video: HTMLMediaElement,
  src: string,
  onLive: (isLive: boolean) => void,
): Promise<boolean> {
  stopStream();
  const mine = generation;
  const { MediaPlayer } = await import("dashjs");
  if (mine !== generation) {
    return false;
  }
  const dash = MediaPlayer().create();
  active = dash;
  dash.on("streamInitialized", () => {
    // for a live stream:
    // html.currenttime is time since stream start
    // html.duration is infinite
    // html.seekable ends at the live edge (see getDuration)
    // player.duration is the size of the seekable range, not a position
    if (active === dash) {
      const isLive = Boolean(dash.isDynamic());
      console.log("DASH stream initialized: isLive %s", isLive);
      onLive(isLive);
    }
  });
  dash.initialize(video, src);
  return true;
}
