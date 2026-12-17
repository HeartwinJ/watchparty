import type { PickerTarget } from "../App/ui/RoomUi";
import { probeAddonsStatus } from "../../api/addons";
import { navigate } from "../../router";
import { setPendingPicker } from "../../utils/pendingPicker";
import { createRoom, RoomLimitError } from "../../utils/rooms";
import { showYourRooms } from "../../utils/myRooms";
import { toast } from "../App/ui/toast";

/** Id of the top bar's search field ("Paste a link" focuses it) */
export const HOME_SEARCH_ID = "home-search";

export function focusHomeSearch() {
  const el = document.getElementById(HOME_SEARCH_ID);
  el?.scrollIntoView?.({ block: "nearest" });
  el?.focus();
}

/**
 * Asks where to open a title and runs `run(roomId)` there (undefined: a new room); resolves undefined when cancelled.
 * Home passes `useOpenWhere().ask`.
 */
export type AskWhere = <T>(
  title: string,
  run: (roomId: string | undefined) => Promise<T>,
) => Promise<T | undefined>;

/** Runs straight away in a new room (no rooms to choose from) */
export const newRoom: AskWhere = (_title, run) => run(undefined);

/**
 * Home's Watch buttons (hero, detail modal): asks where (a new room or one the account hosts), then opens that room
 * with the source picker on the title or episode (`setPendingPicker`). Without AIOStreams there are no streams to
 * pick: a toast says so and offers to paste a link instead. Resolves true when it went to a room.
 */
export async function watchTitle(
  target: PickerTarget,
  name: string,
  ask: AskWhere = newRoom,
): Promise<boolean> {
  if (!(await probeAddonsStatus())) {
    toast(
      `Streams for movies and shows aren't set up here, so ${name} can't play yet. You can paste a link instead.`,
      {
        tone: "warning",
        id: "wp-no-streams",
        action: { label: "Paste a link", onClick: focusHomeSearch },
      },
    );
    return false;
  }
  try {
    const went = await ask(name, async (roomId) => {
      if (roomId) {
        setPendingPicker(roomId, target);
        navigate("/watch/" + encodeURIComponent(roomId));
        return true;
      }
      await createRoom({
        beforeNavigate: (id) => setPendingPicker(id, target),
      });
      return true;
    });
    return went === true;
  } catch (e) {
    console.error(e);
    if (e instanceof RoomLimitError) {
      showYourRooms();
    }
    toast(
      e instanceof RoomLimitError
        ? e.message
        : "Couldn't create a room. Try again in a moment.",
      { tone: "danger", id: "wp-create-room" },
    );
    return false;
  }
}
