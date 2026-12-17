// Home's "Open in": where a Continue watching or Watch later title opens (a new room, or one the account hosts).
import { roomDisplayName } from "./rooms";

/** One existing room to offer: its name and what's going on in it */
export interface RoomChoice {
  roomId: string;
  name: string;
  /** "2 watching · Heat", "Heat", "Nothing playing" */
  sub: string;
  /** People are in it: choosing it changes what they're watching */
  busy: boolean;
}

/** The rooms to offer (the ones the account hosts, in the server's order: most people, then most recent) */
export function roomChoices(hosted: AccountRoom[]): RoomChoice[] {
  return hosted.map((r) => ({
    roomId: r.roomId,
    name: roomDisplayName(r.roomId, r.title),
    sub: [
      r.peopleNow > 0 ? `${r.peopleNow} watching` : "",
      r.nowPlaying || (r.peopleNow > 0 ? "" : "Nothing playing"),
    ]
      .filter(Boolean)
      .join(" · "),
    busy: r.peopleNow > 0,
  }));
}
