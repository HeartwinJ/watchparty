import React, { useEffect, useRef, useState } from "react";
import { ActionIcon, Button, TextInput } from "@mantine/core";
import { IconArrowsShuffle } from "@tabler/icons-react";
import { useAuth } from "../../AuthGate/AuthGate";
import { generateName } from "../../../utils/generateName";
import type { Room } from "../hooks/useRoom";
import { Modal } from "../../Dialog/Dialog";
import styles from "./Shell.module.css";

/** localStorage: this device already picked a display name (the name itself is in "watchparty-username") */
export const NAME_CONFIRMED_KEY = "watchparty-name-confirmed";
const NAME_MAX = 50;

function readConfirmed(): boolean {
  try {
    return window.localStorage.getItem(NAME_CONFIRMED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeConfirmed() {
  try {
    window.localStorage.setItem(NAME_CONFIRMED_KEY, "1");
  } catch {
    // Private mode etc.: they'll be asked again next time
  }
}

/**
 * Anonymous guests (no account) are asked for a display name the first time they enter a room on this device,
 * prefilled with the random name. The name is remembered (like every name) and sent with CMD:name. It can't be
 * skipped, but any non-empty name works.
 */
export const GuestNamePrompt = ({ room }: { room: Room }) => {
  const { role } = useAuth();
  const [opened, setOpened] = useState(
    () => role === "guest" && !readConfirmed(),
  );
  const [draft, setDraft] = useState(room.state.myName);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Goes up with every edit, so a random name that arrives late doesn't replace what was typed meanwhile */
  const edits = useRef(0);
  const myName = room.state.myName;

  // The random name arrives once the socket connects: show it unless they already typed
  useEffect(() => {
    if (!touched) {
      setDraft(myName);
    }
  }, [myName, touched]);

  if (!opened) {
    return null;
  }

  const name = draft.trim().slice(0, NAME_MAX);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name) {
      return;
    }
    if (name !== myName) {
      room.updateName(name);
    }
    writeConfirmed();
    setOpened(false);
  };
  const randomize = async () => {
    setBusy(true);
    const before = edits.current;
    try {
      const generated = await generateName();
      if (edits.current === before) {
        setDraft(generated);
        setTouched(true);
      }
    } catch {
      // Keep the current draft
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened
      onClose={() => {}}
      withCloseButton={false}
      closeOnClickOutside={false}
      closeOnEscape={false}
      centered
      radius="xl"
      size={400}
      zIndex={450}
      title="What should we call you?"
      classNames={{ title: styles.modalTitle, body: styles.modalBody }}
    >
      <form onSubmit={save}>
        <p className={styles.settingsNote}>
          Everyone in the room sees this name next to your messages.
        </p>
        <TextInput
          label="Your name"
          value={draft}
          maxLength={NAME_MAX}
          onChange={(e) => {
            setDraft(e.currentTarget.value);
            setTouched(true);
            edits.current++;
          }}
          onFocus={(e) => e.currentTarget.select()}
          error={touched && !name ? "Enter a name" : undefined}
          data-autofocus
          rightSection={
            <ActionIcon
              variant="subtle"
              color="gray"
              loading={busy}
              onClick={randomize}
              aria-label="Random name"
              title="Random name"
            >
              <IconArrowsShuffle size={16} />
            </ActionIcon>
          }
        />
        <div className={styles.modalFoot}>
          <Button type="submit" disabled={!name}>
            Join the room
          </Button>
        </div>
      </form>
    </Modal>
  );
};
