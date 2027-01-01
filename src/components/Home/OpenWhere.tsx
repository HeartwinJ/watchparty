import { useCallback, useRef, useState } from "react";
import { Text } from "@mantine/core";
import { IconChevronRight, IconPlus } from "@tabler/icons-react";
import { fetchMyRooms } from "../../utils/myRooms";
import { roomChoices, type RoomChoice } from "../../utils/openWhere";
import { Modal } from "../Dialog/Dialog";
import styles from "./OpenWhere.module.css";

interface Pending {
  title: string;
  rooms: RoomChoice[];
  pick: (roomId: string | undefined) => void;
}

/**
 * Home's "Open in": asks where a Continue watching / Watch later title opens, a new room (first) or one of the rooms
 * the account hosts. `ask(title, run)` looks up those rooms; without any it runs straight away in a new room, like
 * before. `run(roomId)` gets undefined for a new room; its promise (and errors) is what `ask` returns. Cancelling
 * resolves to undefined, and so does asking again before the first is done (a double click must not make two rooms).
 * Render `modal` once.
 */
export function useOpenWhere() {
  const [pending, setPending] = useState<Pending | null>(null);
  // Closing the modal: set by `ask` to resolve its promise with nothing
  const cancelRef = useRef<() => void>(() => setPending(null));

  const busy = useRef(false);

  const lookUp = useCallback(
    async <T,>(
      title: string,
      run: (roomId: string | undefined) => Promise<T>,
    ): Promise<T | undefined> => {
      let rooms: RoomChoice[] = [];
      try {
        rooms = roomChoices((await fetchMyRooms()).hosted);
      } catch (e) {
        // Can't list them: a new room, as before
        console.warn("[home]", e);
      }
      if (!rooms.length) {
        return run(undefined);
      }
      return new Promise<T | undefined>((resolve, reject) => {
        setPending({
          title,
          rooms,
          pick: (roomId) => {
            setPending(null);
            run(roomId).then(resolve, reject);
          },
        });
        // Cancelling (closing the modal) resolves with nothing
        cancelRef.current = () => {
          setPending(null);
          resolve(undefined);
        };
      });
    },
    [],
  );
  const ask: typeof lookUp = useCallback(
    async (title, run) => {
      if (busy.current) {
        return undefined;
      }
      busy.current = true;
      try {
        return await lookUp(title, run);
      } finally {
        busy.current = false;
      }
    },
    [lookUp],
  );
  const modal = (
    <Modal
      opened={pending !== null}
      onClose={() => cancelRef.current()}
      title={pending ? `Open ${pending.title} in…` : ""}
      centered
      radius="xl"
      size={460}
      zIndex={500}
    >
      {pending && (
        <>
          <ul className={styles.list} aria-label="Where to open it">
            <li>
              <button
                type="button"
                className={styles.choice}
                onClick={() => pending.pick(undefined)}
              >
                <span className={styles.icon} aria-hidden="true">
                  <IconPlus size={18} />
                </span>
                <span className={styles.info}>
                  <span className={styles.name}>New room</span>
                  <span className={styles.sub}>Start a fresh room for it</span>
                </span>
                <IconChevronRight size={16} aria-hidden="true" />
              </button>
            </li>
            {pending.rooms.map((r) => (
              <li key={r.roomId}>
                <button
                  type="button"
                  className={styles.choice}
                  onClick={() => pending.pick(r.roomId)}
                >
                  <span
                    className={styles.icon}
                    data-live={r.busy || undefined}
                    aria-hidden="true"
                  >
                    {r.name.trim().charAt(0).toUpperCase()}
                  </span>
                  <span className={styles.info}>
                    <span className={styles.name}>{r.name}</span>
                    {r.sub && <span className={styles.sub}>{r.sub}</span>}
                  </span>
                  <IconChevronRight size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {pending.rooms.some((r) => r.busy) && (
            <Text size="xs" c="var(--wp-text-3)" mt="sm">
              In a room with people in it, this starts playing for everyone
              there.
            </Text>
          )}
        </>
      )}
    </Modal>
  );

  return { ask, modal, choosing: pending !== null };
}
