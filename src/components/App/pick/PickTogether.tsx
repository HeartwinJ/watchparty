import type React from "react";
import { useEffect, useState } from "react";
import { Button, Chip, Loader } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import type { Room } from "../hooks/useRoom";
import { UserAvatar } from "../../Avatar/Avatar";
import {
  PICK_GENRES,
  PICK_TYPES,
  TYPE_LABEL,
  pickStage,
  progressText,
  swipingHeadline,
  timeLeft,
} from "./logic";
import { Deck } from "./Deck";
import { MatchReveal, Shortlist, type SaveForLater } from "./Outcome";
import { savedItemFor } from "../watchlist/logic";
import { useCanWatchLater } from "../watchlist/useWatchLater";
import { Modal } from "../../Dialog/Dialog";
import styles from "./Pick.module.css";

const PHONE_QUERY = "(max-width: 768px)";

/** Chips for the content types; at least one stays selected */
function TypeChips({
  allowed,
  value,
  onChange,
}: {
  allowed: readonly PickContentType[];
  value: PickContentType[];
  onChange: (v: PickContentType[]) => void;
}) {
  return (
    <div className={styles.chips}>
      {allowed.map((t) => (
        <Chip
          key={t}
          checked={value.includes(t)}
          onChange={(on) => {
            const next = on ? [...value, t] : value.filter((x) => x !== t);
            if (next.length) {
              onChange(allowed.filter((x) => next.includes(x)));
            }
          }}
        >
          {TYPE_LABEL[t]}
        </Chip>
      ))}
    </div>
  );
}

/** No session yet: the starter picks what the session may include */
function StartForm({ room }: { room: Room }) {
  const [types, setTypes] = useState<PickContentType[]>(["movie", "series"]);
  return (
    <div className={styles.body}>
      <p className={styles.lead}>
        Everyone swipes through their own deck of titles. When you all say yes
        to the same one, it's a match. Nobody sees anyone else's answers.
      </p>
      <div>
        <div className={styles.sectionLabel}>What can we pick?</div>
        <TypeChips allowed={PICK_TYPES} value={types} onChange={setTypes} />
      </div>
      <div className={styles.actions}>
        <Button onClick={() => room.pick.start(types)}>
          Start and invite everyone
        </Button>
      </div>
    </div>
  );
}

/** Joined: this person's genres ("anything" = none) and types within the session's */
function GenreSetup({
  room,
  session,
}: {
  room: Room;
  session: PickSessionInfo;
}) {
  const [genres, setGenres] = useState<string[]>([]);
  const [types, setTypes] = useState<PickContentType[]>(session.types);
  const toggle = (g: string, on: boolean) =>
    setGenres((cur) => (on ? [...cur, g] : cur.filter((x) => x !== g)));
  return (
    <div className={styles.body}>
      <div>
        <div className={styles.sectionLabel}>In the mood for</div>
        <div className={styles.chips}>
          <Chip checked={!genres.length} onChange={() => setGenres([])}>
            Anything
          </Chip>
          {PICK_GENRES.map((g) => (
            <Chip
              key={g}
              checked={genres.includes(g)}
              onChange={(on) => toggle(g, on)}
              disabled={!genres.includes(g) && genres.length >= 8}
            >
              {g}
            </Chip>
          ))}
        </div>
      </div>
      {session.types.length > 1 && (
        <div>
          <div className={styles.sectionLabel}>Show me</div>
          <TypeChips
            allowed={session.types}
            value={types}
            onChange={setTypes}
          />
        </div>
      )}
      <div className={styles.actions}>
        <Button variant="default" onClick={room.pick.leave}>
          Not now
        </Button>
        <Button onClick={() => room.pick.setGenres(genres, types)}>
          Start swiping
        </Button>
      </div>
    </div>
  );
}

/** Everyone's progress (never their answers) */
function Progress({ room, session }: { room: Room; session: PickSessionInfo }) {
  const { nameMap, pictureMap } = room.state;
  return (
    <ul className={styles.people} aria-label="Progress">
      {session.participants.map((p) => (
        <li key={p.clientId} className={styles.person}>
          <UserAvatar
            id={p.clientId}
            name={nameMap[p.clientId]}
            picture={pictureMap[p.clientId]}
            size={24}
          />
          <span className={styles.personName}>
            {nameMap[p.clientId] || "Someone"}
            {p.clientId === room.clientId ? " (you)" : ""}
          </span>
          <span
            className={styles.personProgress}
            data-done={p.done || undefined}
          >
            {progressText(p)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The time left until the shortlist */
function Countdown({ deadline }: { deadline: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <span className={styles.timer} aria-label="Time left">
      {timeLeft(deadline, now)}
    </span>
  );
}

function StatusLine({ session }: { session: PickSessionInfo }) {
  return (
    <div className={styles.status}>
      <span>{swipingHeadline(session.participants.length)}</span>
      <Countdown deadline={session.deadline} />
    </div>
  );
}

/**
 * The Pick together dialog: start, invitation, genres, the private deck, waiting for the others, and the outcome
 * (match reveal or shortlist). A full-screen sheet on phones. Ghosts never see it.
 */
export function PickTogether({ room }: { room: Room }) {
  const { state, clientId, pick } = room;
  // Watch later on the reveal and the shortlist (catalog titles only; accounts only: guests have no list)
  const canSave = useCanWatchLater(room);
  const later: SaveForLater | undefined = !canSave
    ? undefined
    : {
        isSaved: (catalogId) =>
          Boolean(savedItemFor(state.watchlist, catalogId)),
        toggle: (title) => {
          const saved = savedItemFor(
            room.store.get().watchlist,
            title.catalogId,
          );
          room.cmd.watchlist(
            saved
              ? { action: "remove", id: saved.id }
              : { action: "add", item: title },
          );
        },
      };
  const isPhone = useMediaQuery(PHONE_QUERY, false, {
    getInitialValueInEffect: false,
  });
  const session = state.pick;
  const stage = pickStage(session, state.pickDeck, clientId);
  const opened = state.pickOpen && !state.ghost;
  const nameOf = (actor: PlaybackActor | null) =>
    (actor && (state.nameMap[actor.id] || actor.name)) || "Someone";

  let content: React.ReactNode = null;
  if (session.status === "none") {
    content = <StartForm room={room} />;
  } else if (stage === "invited" && session.status === "active") {
    content = (
      <div className={styles.body}>
        <p className={styles.lead}>
          {nameOf(session.startedBy)} started Pick together. Swipe through
          titles privately; when everyone says yes to one, it's a match.
        </p>
        <StatusLine session={session} />
        <Progress room={room} session={session} />
        <div className={styles.actions}>
          <Button onClick={room.pick.join}>Join</Button>
        </div>
      </div>
    );
  } else if (stage === "setup" && session.status === "active") {
    content = <GenreSetup key={session.id} room={room} session={session} />;
  } else if (stage === "deck" && session.status === "active") {
    content = (
      <div className={styles.body}>
        <StatusLine session={session} />
        <Deck
          cards={state.pickDeck.cards}
          onVote={pick.swipe}
          canSave={canSave}
        />
      </div>
    );
  } else if (
    (stage === "loading" || stage === "waiting") &&
    session.status === "active"
  ) {
    content = (
      <div className={styles.body}>
        <StatusLine session={session} />
        <div className={styles.center} role="status">
          {stage === "loading" ? (
            <>
              <Loader size="sm" />
              <span className={styles.lead}>Finding titles…</span>
            </>
          ) : (
            <>
              <h3 className={styles.cardName}>You're through your deck</h3>
              <span className={styles.lead}>
                Waiting for the others. If nobody matches, you'll get a
                shortlist.
              </span>
            </>
          )}
        </div>
        <Progress room={room} session={session} />
      </div>
    );
  } else if (session.status === "matched") {
    content = (
      <MatchReveal
        state={session}
        pick={pick}
        canAct={!state.ghost}
        nameOf={nameOf}
        later={later}
      />
    );
  } else if (session.status === "shortlist") {
    content = (
      <Shortlist
        state={session}
        pick={pick}
        canAct={!state.ghost}
        later={later}
      />
    );
  }

  // Not while invited or picking genres (that step has its own "Not now")
  const inSession =
    session.status === "active" && stage !== "invited" && stage !== "setup";

  return (
    <Modal
      opened={opened}
      onClose={pick.close}
      title="Pick together"
      centered={!isPhone}
      fullScreen={isPhone}
      radius={isPhone ? 0 : "xl"}
      size={520}
      zIndex={400}
      transitionProps={isPhone ? { transition: "slide-up" } : undefined}
      classNames={{
        title: styles.title,
        content: isPhone ? styles.phoneContent : undefined,
      }}
      data-pick-dialog
    >
      <div data-pick-dialog className={styles.body}>
        {content}
        {inSession && (
          <div className={styles.actions}>
            <Button variant="subtle" color="gray" onClick={pick.leave}>
              Leave
            </Button>
            <Button variant="subtle" color="gray" onClick={pick.end}>
              End for everyone
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** The menu item / empty-stage button: joins a running session, otherwise opens the dialog */
export function openPickTogether(room: Room) {
  const s = room.state.pick;
  if (
    s.status === "active" &&
    !s.participants.some((p) => p.clientId === room.clientId)
  ) {
    room.pick.join();
  } else {
    room.pick.open();
  }
}

/** Top bar: a session is running (shown to everyone but ghosts) */
export function PickPill({ room }: { room: Room }) {
  const s = room.state.pick;
  if (room.state.ghost || s.status === "none") {
    return null;
  }
  const label =
    s.status === "matched"
      ? "It's a match"
      : s.status === "shortlist"
        ? "Shortlist"
        : `Picking · ${s.participants.length}`;
  return (
    <Button
      size="compact-sm"
      variant="light"
      radius="xl"
      onClick={() => openPickTogether(room)}
      aria-label={`Pick together: ${label}`}
    >
      {label}
    </Button>
  );
}
