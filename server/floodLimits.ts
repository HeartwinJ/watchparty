// How fast one person can do what everyone in the room sees: chat lines, names and video changes. Only what a person
// sends counts; the queue and the next episode go on by themselves however fast that is.
import type { Socket } from "socket.io";
import { createWindowLimiter } from "./callState.ts";

export const FLOOD_LIMITS = {
  chat: {
    max: 10,
    windowMs: 10_000,
    message: "You're sending messages too fast. Wait a few seconds.",
  },
  name: {
    max: 5,
    windowMs: 60_000,
    message: "You're changing your name too often. Try again in a minute.",
  },
  video: {
    max: 10,
    windowMs: 10_000,
    message: "You're changing the video too fast. Wait a few seconds.",
  },
};

/**
 * One room's limits. They count per person rather than per tab: by account or guest grant, or by clientId when
 * everyone is the same account (`sharedAccount`, open mode).
 */
export class FloodLimits {
  private limiters = Object.fromEntries(
    Object.entries(FLOOD_LIMITS).map(([kind, { max, windowMs }]) => [
      kind,
      createWindowLimiter(max, windowMs),
    ]),
  ) as Record<
    keyof typeof FLOOD_LIMITS,
    ReturnType<typeof createWindowLimiter>
  >;
  private sharedAccount: boolean;

  constructor(sharedAccount: boolean) {
    this.sharedAccount = sharedAccount;
  }

  /** Counts one; false when it has to be dropped, and the first time in a window the sender is told why */
  allow(kind: keyof typeof FLOOD_LIMITS, socket: Socket): boolean {
    const { max, message } = FLOOD_LIMITS[kind];
    const count = this.limiters[kind].hit(this.personOf(socket));
    if (count === max + 1) {
      socket.emit("errorMessage", message);
    }
    return count <= max;
  }

  private personOf({ data, clientId }: Socket): string {
    if (data?.userId && !this.sharedAccount) {
      return "account:" + data.userId;
    }
    return data?.guestId ? "guest:" + data.guestId : "client:" + clientId;
  }
}
