// Meeting view: while nothing plays and people are in the voice call, the player area shows a grid of the call's
// members (MeetingView.tsx) instead of "Nothing playing". Pure, so PlayerArea and useCall (wantsVideo) agree.
import type { CallUiState } from "./callReducer";

/**
 * Whether the player shows the meeting grid: no media in the room (a screen or file share counts as media) and at
 * least one person in the call (us or anyone else, so you can see who's waiting and join them). Never for a ghost,
 * who gets no call state anyway.
 */
export function showMeeting(s: {
  roomMedia: string;
  ghost: boolean;
  call: Pick<CallUiState, "members">;
}): boolean {
  return !s.roomMedia && !s.ghost && s.call.members.length > 0;
}
