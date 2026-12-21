import { apiFetch, apiUrl } from "../../../utils/api";
import { isWebRTCShare } from "../logic/media";
import type { RoomState } from "../roomState";
import { canControlRoom } from "../roomState";
import { toast } from "../ui/toast";

/**
 * "Download video" in the top bar's menu: only for people who can control the room (its host, the platform owner),
 * never ghosts, and only while an AIOStreams stream is on (the server decides for real, see
 * server/videoDownload.ts).
 */
export function canDownloadVideo(
  state: Pick<RoomState, "roomHost" | "ghost" | "roomMedia" | "videoMeta">,
): boolean {
  return (
    canControlRoom(state) &&
    !!state.roomMedia &&
    !isWebRTCShare(state.roomMedia) &&
    state.videoMeta?.source === "aiostreams"
  );
}

const REASONS: Record<string, string> = {
  forbidden: "Only the room's host can download the video.",
  not_downloadable: "Only Movies & Shows streams can be downloaded.",
  not_found: "This room doesn't exist any more.",
};

/** Opens a URL as a download (a hidden link, so it works with cookies and on phones) */
function startDownload(href: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = "";
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * Downloads the room's video through our own route (`GET /rooms/:roomId/download`): the server fetches the stream,
 * so the page only ever sees our URL, never the stream's. Asks first (`?check=1`) so a refusal shows as a toast
 * instead of a failed download.
 */
export async function downloadRoomVideo(
  roomId: string,
  open: (href: string) => void = startDownload,
): Promise<boolean> {
  const path = `/rooms/${encodeURIComponent(roomId)}/download`;
  let resp: Response;
  try {
    resp = await apiFetch(`${path}?check=1`);
  } catch {
    toast("Couldn't reach the server to download the video.", {
      id: "download-video",
      tone: "danger",
    });
    return false;
  }
  if (!resp.ok) {
    const error = await resp
      .json()
      .then((b: { error?: unknown }) => String(b?.error ?? ""))
      .catch(() => "");
    toast(REASONS[error] ?? "Couldn't download the video.", {
      id: "download-video",
      tone: "danger",
    });
    return false;
  }
  open(apiUrl(path));
  toast("Your download is starting.", { id: "download-video" });
  return true;
}
