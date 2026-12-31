import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Loader, Skeleton } from "@mantine/core";
import {
  IconCheck,
  IconListDetails,
  IconPlayerPlayFilled,
  IconPlaylistAdd,
  IconX,
} from "@tabler/icons-react";
import {
  getAnimeSeasons,
  getMeta,
  type AnimeSeason,
  type Episode,
  type Meta,
} from "../../../api/addons";
import { fetchSeriesProgress } from "../../../utils/history";
import { useAuth } from "../../AuthGate/AuthGate";
import { progressFor } from "../../Home/titleDetail";
import type { Room } from "../hooks/useRoom";
import {
  baseContentId,
  episodeCode,
  formatAirDate,
} from "../picker/pickerLogic";
import { Img } from "../picker/RootViews";
import { useLoad } from "../picker/useLoad";
import { useRoomUi } from "../ui/RoomUi";
import {
  metaForEpisode,
  rowStatuses,
  seasonLabels,
  seasonOf,
  type RowStatus,
} from "./logic";
import type { EpisodePlay } from "./useEpisodePlay";
import styles from "./Episodes.module.css";

/**
 * The current show's seasons and episodes, inside the player's drawer (PlayerMenu). Choosing an episode plays it for
 * the whole room (asking first when others are here); the server picks the stream. "Choose stream" opens the source
 * picker on the episode instead.
 */
export function EpisodeList({
  room,
  current,
  play,
  onClose,
}: {
  room: Room;
  /** The current video's metadata (listedEpisode) */
  current: VideoMeta;
  play: EpisodePlay;
  onClose: () => void;
}) {
  const ui = useRoomUi();
  const playingId = baseContentId(current.id);
  // Kitsu lists each season of an anime as its own show; the list can switch between them
  const { data: shows = NO_SHOWS } = useLoad<AnimeSeason[]>(
    playingId.startsWith("kitsu:") ? `seasons:${playingId}` : null,
    (signal) => getAnimeSeasons(playingId, signal),
  );
  const labels = useMemo(() => seasonLabels(shows), [shows]);
  const [picked, setPicked] = useState<string | null>(null);
  // Back to what's playing when the room moves on to another show
  const showId = shows.some((s) => s.id === picked) ? picked! : playingId;
  const other =
    showId === playingId ? undefined : shows.find((s) => s.id === showId);
  const {
    data: meta,
    error,
    retry,
  } = useLoad<Meta>(`meta:${current.type}:${showId}`, (signal) =>
    getMeta(current.type, showId, signal),
  );
  const progress = useProgress(showId);
  const [chosen, setChosen] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const season = chosen ?? (meta ? seasonOf(meta, current) : null);
  const statuses = useMemo(
    () => (meta ? rowStatuses(meta, current, progress) : null),
    [meta, current, progress],
  );
  const queued = useMemo(
    () => new Set(room.state.playlist.map((v) => v.meta?.id)),
    [room.state.playlist],
  );

  // Start at the current episode (or the top of another season). Only the list scrolls, never the page.
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const list = listRef.current;
    if (!list) {
      return;
    }
    const row = list.querySelector<HTMLElement>('[data-status="playing"]');
    list.scrollTop = row
      ? row.offsetTop - (list.clientHeight - row.offsetHeight) / 2
      : 0;
  }, [meta, season]);

  const choose = (ep: Episode) => {
    if (room.state.participants.length > 1) {
      setConfirming(ep.id);
    } else {
      play.request(ep, "play");
    }
  };
  const chooseStream = async (ep: Episode) => {
    onClose();
    // The picker is a dialog on the page, which element fullscreen would hide
    if (room.player.isFullscreen()) {
      await room.player.toggleFullscreen();
    }
    ui.openPickerAt({
      kind: "streams",
      videoMeta: metaForEpisode(current, ep, shows),
    });
  };
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A long franchise's seasons don't all fit: start at the one that's playing
    const tabs = tabsRef.current;
    const tab = tabs?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (tabs && tab) {
      tabs.scrollLeft =
        tab.offsetLeft - (tabs.clientWidth - tab.offsetWidth) / 2;
    }
  }, [shows]);
  const episodes = meta?.seasons.find((s) => s.season === season)?.episodes;

  return (
    // Keys belong to the list: Space presses the focused button instead of pausing the room
    <div className={styles.root} data-no-shortcuts>
      <header className={styles.head}>
        <div className={styles.headText}>
          <h3>{meta?.name ?? other?.name ?? current.title}</h3>
          <span>
            Now playing {other ? `${current.title} ` : ""}
            {episodeCode(current.season, current.episode)}
          </span>
        </div>
        <button
          type="button"
          className={styles.icon}
          aria-label="Close episodes"
          onClick={onClose}
        >
          <IconX size={18} />
        </button>
      </header>
      {shows.length > 1 && (
        <div
          className={styles.seasons}
          role="group"
          aria-label="Seasons of this anime"
          ref={tabsRef}
        >
          {shows.map((s, i) => (
            <button
              key={s.id}
              type="button"
              className={styles.season}
              aria-pressed={s.id === showId}
              title={s.name}
              onClick={() => {
                setPicked(s.id);
                setChosen(null);
                setConfirming(null);
              }}
            >
              {labels[i]}
            </button>
          ))}
        </div>
      )}
      {meta && meta.seasons.length > 1 && (
        <div className={styles.seasons} role="group" aria-label="Season">
          {meta.seasons.map((s) => (
            <button
              key={s.season}
              type="button"
              className={styles.season}
              aria-pressed={s.season === season}
              onClick={() => {
                setChosen(s.season);
                setConfirming(null);
              }}
            >
              {s.season === 0 ? "Specials" : `Season ${s.season}`}
            </button>
          ))}
        </div>
      )}
      {play.failed && (
        <div className={styles.notice} role="alert">
          <span>{play.failed.text}</span>
          <Button
            size="compact-sm"
            variant="light"
            onClick={() => chooseStream(play.failed!.episode)}
          >
            Choose stream
          </Button>
        </div>
      )}
      {error ? (
        <div className={styles.notice} role="alert">
          <span>Couldn't load the episodes.</span>
          <Button size="compact-sm" variant="light" onClick={retry}>
            Retry
          </Button>
        </div>
      ) : !meta ? (
        <div className={styles.loading} role="status" aria-label="Loading">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={56} radius="md" />
          ))}
        </div>
      ) : !episodes?.length ? (
        <p className={styles.empty}>No episodes are listed for this show.</p>
      ) : (
        <ol className={styles.list} ref={listRef}>
          {episodes.map((ep) => (
            <EpisodeRow
              key={ep.id}
              episode={ep}
              showName={other?.name}
              status={statuses?.get(ep.id) ?? "unwatched"}
              queued={queued.has(ep.id)}
              pending={
                play.pending?.episode.id === ep.id ? play.pending.mode : null
              }
              confirming={confirming === ep.id}
              onChoose={() => choose(ep)}
              onConfirm={() => {
                setConfirming(null);
                play.request(ep, "play");
              }}
              onCancel={() => setConfirming(null)}
              onQueue={() => play.request(ep, "queue")}
              onStreams={() => chooseStream(ep)}
            />
          ))}
        </ol>
      )}
    </div>
  );
}

const NO_SHOWS: AnimeSeason[] = [];

/** The account's place in this show, for the watched marks (guests have none) */
function useProgress(showId: string): SeriesProgressItem | null {
  const account = useAuth().role === "account";
  const [progress, setProgress] = useState<SeriesProgressItem | null>(null);
  useEffect(() => {
    setProgress(null);
    if (!account) {
      return;
    }
    const ctrl = new AbortController();
    fetchSeriesProgress(ctrl.signal).then(
      (all) => {
        if (!ctrl.signal.aborted) {
          setProgress(progressFor(all, showId));
        }
      },
      () => {
        // Only the marks are missing
      },
    );
    return () => ctrl.abort();
  }, [account, showId]);
  return progress;
}

const STATUS_LABEL: Record<RowStatus, string> = {
  playing: "now playing",
  unaired: "not aired yet",
  watched: "watched",
  current: "in progress",
  unwatched: "",
};

function EpisodeRow(props: {
  episode: Episode;
  /** Set for another season than the one playing: its episodes have the same numbers */
  showName?: string;
  status: RowStatus;
  queued: boolean;
  pending: EpisodePlayCommand["mode"] | null;
  confirming: boolean;
  onChoose: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  onQueue: () => void;
  onStreams: () => void;
}) {
  const { episode: ep, status, pending } = props;
  const name = ep.title ?? `Episode ${ep.episode}`;
  const code = episodeCode(ep.season, ep.episode);
  const date = formatAirDate(ep.released);
  const off = status === "playing" || status === "unaired";
  return (
    <li className={styles.row} data-status={status}>
      <button
        type="button"
        className={styles.main}
        disabled={off || pending === "play"}
        aria-current={status === "playing" || undefined}
        aria-label={[`Play ${code}`, name, STATUS_LABEL[status]]
          .filter(Boolean)
          .join(", ")}
        onClick={props.onChoose}
      >
        <span className={styles.still}>
          <Img src={ep.thumbnail} />
          {pending === "play" ? (
            <Loader size={18} color="var(--wp-on-video)" />
          ) : (
            !off && <IconPlayerPlayFilled size={18} className={styles.play} />
          )}
        </span>
        <span className={styles.text}>
          <span className={styles.title}>
            {ep.episode}. {name}
          </span>
          <span className={styles.sub}>
            {pending === "play" ? (
              "Finding a stream…"
            ) : status === "playing" ? (
              <span className={styles.accent}>Now playing</span>
            ) : status === "unaired" ? (
              `Airs ${date}`
            ) : (
              <>
                {status === "watched" && (
                  <span className={styles.watched}>
                    <IconCheck size={13} aria-hidden="true" /> Watched
                  </span>
                )}
                {status === "current" && (
                  <span className={styles.accent}>In progress</span>
                )}
                {date && <span>{date}</span>}
              </>
            )}
          </span>
        </span>
      </button>
      {status !== "playing" && (
        <>
          {status !== "unaired" && (
            <button
              type="button"
              className={styles.icon}
              disabled={props.queued || pending === "queue"}
              aria-label={
                props.queued ? `${code} is in the queue` : `Queue ${code}`
              }
              title={props.queued ? "In the queue" : "Add to queue"}
              onClick={props.onQueue}
            >
              {pending === "queue" ? (
                <Loader size={16} />
              ) : props.queued ? (
                <IconCheck size={18} />
              ) : (
                <IconPlaylistAdd size={18} />
              )}
            </button>
          )}
          <button
            type="button"
            className={styles.icon}
            aria-label={`Choose stream for ${code}`}
            title="Choose stream"
            onClick={props.onStreams}
          >
            <IconListDetails size={18} />
          </button>
        </>
      )}
      {props.confirming && (
        <div
          className={styles.confirm}
          role="group"
          aria-label={`Play ${code}`}
        >
          <span>
            Play {props.showName ? `${props.showName} ` : ""}
            {code} for everyone?
          </span>
          <Button size="compact-sm" autoFocus onClick={props.onConfirm}>
            Play
          </Button>
          <Button
            size="compact-sm"
            variant="subtle"
            color="gray"
            onClick={props.onCancel}
          >
            Cancel
          </Button>
        </div>
      )}
    </li>
  );
}
