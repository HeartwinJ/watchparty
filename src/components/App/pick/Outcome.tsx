import { useEffect, useState } from "react";
import { ActionIcon, Button } from "@mantine/core";
import {
  IconBookmark,
  IconBookmarkFilled,
  IconPlayerPlay,
} from "@tabler/icons-react";
import { isAddonsConfigured, probeAddonsStatus } from "../../../api/addons";
import { useRoomUi } from "../ui/RoomUi";
import type { PickTogetherApi } from "./usePickTogether";
import { cardFacts, countsText } from "./logic";
import { Poster } from "./Deck";
import { titleInputFromCard } from "../watchlist/logic";
import { WatchLaterButton } from "../watchlist/WatchLaterButton";

/** Saving a picked title to the room's Watch later list */
export interface SaveForLater {
  isSaved: (catalogId: string) => boolean;
  toggle: (title: WatchlistTitleInput) => void;
}

/** The shortlist's compact toggle */
function SaveIcon({ card, later }: { card: PickCard; later: SaveForLater }) {
  const title = titleInputFromCard(card)!;
  const saved = later.isSaved(title.catalogId);
  return (
    <ActionIcon
      variant={saved ? "light" : "subtle"}
      color={saved ? undefined : "gray"}
      size="lg"
      aria-pressed={saved}
      aria-label={
        saved
          ? `Remove ${card.name} from Watch later`
          : `Save ${card.name} for later`
      }
      title={saved ? "On Watch later" : "Watch later"}
      onClick={() => later.toggle(title)}
    >
      {saved ? <IconBookmarkFilled size={18} /> : <IconBookmark size={18} />}
    </ActionIcon>
  );
}

/** "Watch later" for a catalog title (not for the room's own queue/history items or saved links) */
function SaveButton({
  card,
  later,
}: {
  card: PickCard;
  later: SaveForLater | undefined;
}) {
  const title = titleInputFromCard(card);
  if (!later || !title) {
    return null;
  }
  return (
    <WatchLaterButton
      saved={later.isSaved(title.catalogId)}
      onToggle={() => later.toggle(title)}
      name={card.name}
    />
  );
}
import styles from "./Pick.module.css";

function Overlap({ value }: { value: number | null }) {
  return value === null ? null : (
    <div className={styles.overlap}>Your tastes overlapped {value}%</div>
  );
}

/** Whether this server can list a title's streams (AIOStreams) */
function useStreamsConfigured() {
  const [ok, setOk] = useState(isAddonsConfigured);
  useEffect(() => {
    let live = true;
    void probeAddonsStatus().then((v) => live && setOk(v));
    return () => {
      live = false;
    };
  }, []);
  return ok;
}

/**
 * The match reveal: the title everyone liked (or the one chosen from the shortlist) and "Play now": queue/history
 * items play straight away, catalog titles open the source picker on their streams.
 */
export function MatchReveal({
  state,
  pick,
  canAct,
  nameOf,
  later,
}: {
  state: Extract<PickState, { status: "matched" }>;
  pick: PickTogetherApi;
  canAct: boolean;
  nameOf: (actor: PlaybackActor | null) => string;
  later?: SaveForLater;
}) {
  const ui = useRoomUi();
  const streamsOk = useStreamsConfigured();
  const [needLink, setNeedLink] = useState(false);
  const { card, play, via, by } = state.result;
  const resolving = play.kind === "streams" && play.resolving;

  const playNow = () => {
    if (play.kind === "room") {
      pick.playInRoom();
      return;
    }
    if (!streamsOk) {
      setNeedLink(true);
      return;
    }
    pick.close();
    if (play.meta) {
      ui.openPickerAt({ kind: "streams", videoMeta: play.meta });
    } else {
      ui.openPickerAt({ kind: "search", query: card.name });
    }
  };
  const pasteLink = () => {
    pick.close();
    ui.openPicker();
  };
  const episode =
    play.kind === "streams" && play.meta?.season && play.meta.episode
      ? `Starts at S${String(play.meta.season).padStart(2, "0")}E${String(play.meta.episode).padStart(2, "0")}${play.meta.episodeTitle ? ` · ${play.meta.episodeTitle}` : ""}`
      : null;

  return (
    <div className={styles.reveal} data-testid="pick-match">
      <div className={styles.revealKicker}>
        {via === "match"
          ? "It's a match"
          : `${nameOf(by)} picked from the shortlist`}
      </div>
      <Poster src={card.poster} className={styles.revealPoster} />
      <h3 className={styles.cardName}>{card.name}</h3>
      <div className={styles.facts}>{cardFacts(card).join(" · ")}</div>
      {episode && <div className={styles.facts}>{episode}</div>}
      <Overlap value={state.overlap} />
      {canAct && <SaveButton card={card} later={later} />}
      {needLink && (
        <div className={styles.notice} role="status">
          This server can't look up streams for titles (AIOStreams isn't set
          up). Paste a link to {card.name} instead.
        </div>
      )}
      {canAct && (
        <div className={styles.actions}>
          {via === "match" && (
            <Button variant="default" onClick={pick.keepSwiping}>
              Keep swiping
            </Button>
          )}
          {needLink ? (
            <Button onClick={pasteLink}>Paste a link</Button>
          ) : (
            <Button
              leftSection={<IconPlayerPlay size={18} />}
              onClick={playNow}
              loading={resolving}
            >
              Play now
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** No match: the top 3 by fewest no's, then most yes's (counts only). Anyone can pick one. */
export function Shortlist({
  state,
  pick,
  canAct,
  later,
}: {
  state: Extract<PickState, { status: "shortlist" }>;
  pick: PickTogetherApi;
  canAct: boolean;
  later?: SaveForLater;
}) {
  return (
    <div className={styles.body} data-testid="pick-shortlist">
      <p className={styles.lead}>
        No title got everyone's yes. These came closest:
      </p>
      {state.shortlist.length ? (
        <ul className={styles.shortlist}>
          {state.shortlist.map((item) => (
            <li key={item.card.id} className={styles.shortItem}>
              <Poster src={item.card.poster} className={styles.shortPoster} />
              <div className={styles.shortText}>
                <span className={styles.shortName}>{item.card.name}</span>
                <span className={styles.facts}>
                  {cardFacts(item.card).join(" · ")}
                </span>
                <span className={styles.counts}>{countsText(item)}</span>
              </div>
              {canAct && later && titleInputFromCard(item.card) && (
                <SaveIcon card={item.card} later={later} />
              )}
              {canAct && (
                <Button
                  size="compact-md"
                  variant="light"
                  onClick={() => pick.choose(item.card.id)}
                  aria-label={`Pick ${item.card.name}`}
                >
                  Pick
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.lead}>Nobody said yes to anything this time.</p>
      )}
      <Overlap value={state.overlap} />
      {canAct && (
        <div className={styles.actions}>
          <Button variant="default" onClick={pick.end}>
            End Pick together
          </Button>
        </div>
      )}
    </div>
  );
}
