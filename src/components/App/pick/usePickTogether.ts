import { useMemo } from "react";
import { notifications } from "@mantine/notifications";
import type { RoomStore } from "../roomState";
import type { RoomCommands } from "../socketEvents";
import { toast } from "../ui/toast";
import { applyDeck, EMPTY_DECK, isParticipant, removeCard } from "./logic";

const TOAST_ID = "wp-pick";

/**
 * Pick together, client side: holds the room's session state (REC:pick) and our private deck (REC:pickDeck), shows
 * invitations and outcomes as toasts while the dialog is closed, and sends CMD:pick. The server decides everything.
 */
export function usePickTogether(opts: {
  store: RoomStore;
  cmd: RoomCommands;
  clientId: string;
}) {
  const { store, cmd, clientId } = opts;

  return useMemo(() => {
    const open = () => store.set({ pickOpen: true });
    const close = () => store.set({ pickOpen: false });
    const nameOf = (actor: PlaybackActor | null | undefined) =>
      (actor && (store.get().nameMap[actor.id] || actor.name)) || "Someone";

    const join = () => {
      cmd.pick({ action: "join" });
      open();
    };

    /** REC:pick */
    const onState = (next: PickState) => {
      const s = store.get();
      const prev = s.pick;
      const wasIn = isParticipant(prev, clientId);
      const isIn = isParticipant(next, clientId);
      store.set({
        pick: next,
        // A new session (or none): forget the old cards
        ...(next.status === "none" ||
        (s.pickDeck.id && s.pickDeck.id !== next.id)
          ? { pickDeck: EMPTY_DECK }
          : {}),
      });
      if (s.ghost) {
        // View only: no invitations
        return;
      }
      if (next.status === "none") {
        if (prev.status !== "none") {
          notifications.hide(TOAST_ID);
          if (next.ended === "played") {
            close();
          } else if (
            wasIn &&
            next.ended === "ended" &&
            next.by &&
            next.by.id !== clientId
          ) {
            toast(`${nameOf(next.by)} ended Pick together.`, {
              id: TOAST_ID,
            });
          }
        }
        return;
      }
      const showAction = { label: "Show", onClick: open };
      if (next.status === "active") {
        const fresh = prev.status === "none" || prev.id !== next.id;
        if (fresh && !isIn) {
          toast(`${nameOf(next.startedBy)} started Pick together`, {
            id: TOAST_ID,
            title: "Pick together",
            duration: 12000,
            action: { label: "Join", onClick: join },
          });
        }
        return;
      }
      if (prev.status === next.status || s.pickOpen) {
        return;
      }
      if (next.status === "matched") {
        toast(`It's a match: ${next.result.card.name}`, {
          id: TOAST_ID,
          title: "Pick together",
          tone: "success",
          action: showAction,
        });
      } else if (isIn) {
        toast("No match this time. Pick one from the shortlist.", {
          id: TOAST_ID,
          title: "Pick together",
          action: showAction,
        });
      }
    };

    /** REC:pickDeck */
    const onDeck = (deck: PickDeck) => {
      if (!deck || typeof deck.id !== "string" || !Array.isArray(deck.cards)) {
        return;
      }
      store.set({ pickDeck: applyDeck(store.get().pickDeck, deck) });
    };

    return {
      onState,
      onDeck,
      open,
      close,
      /** The starter: allowed types (then this person picks genres) */
      start: (types: PickContentType[]) => {
        cmd.pick({ action: "start", types });
        open();
      },
      join,
      setGenres: (genres: string[], types: PickContentType[]) =>
        cmd.pick({ action: "genres", genres, types }),
      /** Takes the card off our deck right away; the server deals more */
      swipe: (id: string, vote: PickVote) => {
        store.set({ pickDeck: removeCard(store.get().pickDeck, id) });
        cmd.pick({ action: "swipe", id, vote });
      },
      leave: () => {
        cmd.pick({ action: "leave" });
        store.set({ pickDeck: EMPTY_DECK });
        close();
      },
      end: () => cmd.pick({ action: "end" }),
      choose: (id: string) => cmd.pick({ action: "choose", id }),
      keepSwiping: () => cmd.pick({ action: "continue" }),
      /** A picked queue/history item: the server hosts it */
      playInRoom: () => cmd.pick({ action: "play" }),
    };
  }, [store, cmd, clientId]);
}

export type PickTogetherApi = ReturnType<typeof usePickTogether>;
