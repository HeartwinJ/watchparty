import React, { useEffect, useMemo, useState } from "react";
import { Button, Loader } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconBookmark,
  IconBookmarkFilled,
  IconCheck,
  IconPlayerPlayFilled,
  IconStarFilled,
} from "@tabler/icons-react";
import {
  getMeta,
  isAbortError,
  type Episode,
  type Meta,
} from "../../api/addons";
import { fetchMoreLikeThis, toTitleRef } from "../../api/explore";
import { fetchSeriesProgress } from "../../utils/history";
import { buildVideoMeta } from "../App/picker/pickerLogic";
import type { PickerTarget } from "../App/ui/RoomUi";
import { TitleCard, type CardTitle } from "./TitleCard";
import {
  episodeState,
  initialSeason,
  nextEpisode,
  orderedEpisodes,
  progressFor,
  shortEpisode,
} from "./titleDetail";
import type { WatchLater } from "../../utils/watchLaterList";
import { Modal } from "../Dialog/Dialog";
import styles from "./TitleModal.module.css";

type Load =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; meta: Meta; progress: SeriesProgressItem | null };

/**
 * A title's details (Home's "More info" and every poster card): art, logo or name, year, runtime, rating, genres and
 * description. Series get a season picker and their episodes, with the account's progress (series_progress) marked.
 * Watch opens a room with the source picker on the movie, the next episode or a chosen one; Watch later toggles it;
 * "More like this" shows similar titles (shared genres, close in year, popular).
 */
export const TitleModal = ({
  title,
  onClose,
  onWatch,
  onOpenTitle,
  watchLater,
}: {
  title: CardTitle | null;
  onClose: () => void;
  onWatch: (target: PickerTarget, name: string) => void;
  onOpenTitle: (title: CardTitle) => void;
  watchLater: WatchLater;
}) => {
  const isPhone = useMediaQuery("(max-width: 768px)", false, {
    getInitialValueInEffect: false,
  });
  return (
    <Modal.Root
      opened={title !== null}
      onClose={onClose}
      size={860}
      fullScreen={isPhone}
      zIndex={420}
      centered
    >
      <Modal.Overlay />
      <Modal.Content className={styles.content}>
        <Modal.CloseButton className={styles.close} aria-label="Close" />
        {title && (
          <Details
            key={`${title.kind}:${title.id}`}
            title={title}
            onWatch={onWatch}
            onOpenTitle={onOpenTitle}
            watchLater={watchLater}
          />
        )}
      </Modal.Content>
    </Modal.Root>
  );
};

const Details = ({
  title,
  onWatch,
  onOpenTitle,
  watchLater,
}: {
  title: CardTitle;
  onWatch: (target: PickerTarget, name: string) => void;
  onOpenTitle: (title: CardTitle) => void;
  watchLater: WatchLater;
}) => {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [season, setSeason] = useState<number | null>(null);
  const [more, setMore] = useState<ExploreItem[]>([]);

  useEffect(() => {
    const ctrl = new AbortController();
    Promise.all([
      getMeta(title.kind, title.id, ctrl.signal),
      title.type === "series"
        ? fetchSeriesProgress(ctrl.signal).catch(() => [])
        : Promise.resolve([]),
    ])
      .then(([meta, all]) => {
        const progress = progressFor(all, title.id);
        setLoad({ status: "ready", meta, progress });
        setSeason(
          initialSeason(meta, nextEpisode(meta, progress)?.episode ?? null),
        );
        fetchMoreLikeThis(
          {
            kind: title.kind,
            id: title.id,
            genres: meta.genres.length ? meta.genres : (title.genres ?? []),
            year: meta.year ?? title.year ?? null,
          },
          ctrl.signal,
        )
          .then((items) =>
            setMore(items.filter((i) => i.id !== title.id).slice(0, 12)),
          )
          .catch(() => {});
      })
      .catch((e) => {
        if (!isAbortError(e)) {
          setLoad({ status: "error" });
        }
      });
    return () => ctrl.abort();
  }, [title]);

  const meta = load.status === "ready" ? load.meta : null;
  const progress = load.status === "ready" ? load.progress : null;
  const ref = toTitleRef({ rating: null, genres: [], ...title });
  const name = meta?.name || title.name;
  const episodes = useMemo(() => (meta ? orderedEpisodes(meta) : []), [meta]);
  const next = meta ? nextEpisode(meta, progress) : null;
  const isSeries = Boolean(meta && meta.seasons.length);

  const watchEpisode = (episode: Episode) =>
    onWatch(
      {
        kind: "streams",
        videoMeta: buildVideoMeta(
          { title: ref, episode },
          { bingeGroup: null },
        ),
      },
      `${name} ${shortEpisode(episode)}`,
    );
  const watch = () => {
    if (isSeries && next) {
      watchEpisode(next.episode);
    } else {
      onWatch({ kind: "title", title: ref }, name);
    }
  };
  const watchLabel =
    isSeries && next
      ? `${next.resume ? "Resume" : "Watch"} ${shortEpisode(next.episode)}`
      : "Watch";
  const saved = watchLater.available && watchLater.has(title.id);
  const facts = [
    (meta?.year ?? title.year) ? String(meta?.year ?? title.year) : null,
    meta?.runtime || null,
  ].filter(Boolean);
  const genres = meta?.genres.length ? meta.genres : (title.genres ?? []);
  const shownSeason = meta?.seasons.find((s) => s.season === season) ?? null;

  return (
    <>
      <div className={styles.header}>
        {meta?.background && (
          <img
            className={styles.backdrop}
            src={meta.background}
            alt=""
            referrerPolicy="no-referrer"
          />
        )}
        <div className={styles.scrim} aria-hidden="true" />
        <div className={styles.headerContent}>
          <Modal.Title className={styles.title}>
            {meta?.logo ? (
              <img
                className={styles.logo}
                src={meta.logo}
                alt={name}
                referrerPolicy="no-referrer"
              />
            ) : (
              name
            )}
          </Modal.Title>
          <div className={styles.facts}>
            {facts.map((f) => (
              <span key={String(f)}>{f}</span>
            ))}
            {title.rating ? (
              <span className={styles.rating}>
                <IconStarFilled size={12} aria-hidden="true" />
                {title.rating.toFixed(1)}
              </span>
            ) : null}
            {genres.length > 0 && <span>{genres.slice(0, 4).join(", ")}</span>}
          </div>
          <div className={styles.actions}>
            <Button
              leftSection={<IconPlayerPlayFilled size={16} />}
              onClick={watch}
              disabled={load.status === "loading"}
            >
              {watchLabel}
            </Button>
            {watchLater.available && (
              <Button
                variant="default"
                leftSection={
                  saved ? (
                    <IconBookmarkFilled size={16} />
                  ) : (
                    <IconBookmark size={16} />
                  )
                }
                onClick={() => watchLater.toggle(title)}
                aria-pressed={saved}
              >
                Watch later
              </Button>
            )}
          </div>
        </div>
      </div>
      <Modal.Body className={styles.body}>
        {load.status === "loading" && (
          <div className={styles.loading} role="status">
            <Loader size="sm" /> Loading details…
          </div>
        )}
        {load.status === "error" && (
          <p className={styles.muted} role="alert">
            Couldn't load the details. You can still watch it.
          </p>
        )}
        {meta?.description && (
          <p className={styles.description}>{meta.description}</p>
        )}

        {isSeries && meta && (
          <section aria-labelledby="episodes-title" className={styles.section}>
            <div className={styles.sectionHead}>
              <h3 id="episodes-title">Episodes</h3>
              {meta.seasons.length > 1 && (
                <div
                  className={styles.seasons}
                  role="group"
                  aria-label="Season"
                >
                  {meta.seasons.map((s) => (
                    <button
                      key={s.season}
                      type="button"
                      className={styles.seasonChip}
                      aria-pressed={s.season === season}
                      onClick={() => setSeason(s.season)}
                    >
                      {s.season === 0 ? "Specials" : `Season ${s.season}`}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <ol className={styles.episodes}>
              {(shownSeason?.episodes ?? []).map((ep) => {
                const state = episodeState(episodes, ep, progress);
                return (
                  <li key={ep.id}>
                    <button
                      type="button"
                      className={styles.episode}
                      data-state={state}
                      onClick={() => watchEpisode(ep)}
                      aria-label={`Watch episode ${ep.episode}${ep.title ? `, ${ep.title}` : ""}${
                        state === "watched"
                          ? ", watched"
                          : state === "current"
                            ? ", in progress"
                            : ""
                      }`}
                    >
                      <span className={styles.epNumber}>{ep.episode}</span>
                      <span className={styles.epTitle}>
                        {ep.title || `Episode ${ep.episode}`}
                      </span>
                      {state === "watched" && (
                        <IconCheck
                          size={16}
                          className={styles.epWatched}
                          aria-hidden="true"
                        />
                      )}
                      {state === "current" && (
                        <span className={styles.epCurrent}>In progress</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        )}

        {more.length > 0 && (
          <section aria-labelledby="more-title" className={styles.section}>
            <h3 id="more-title">More like this</h3>
            <ul className={styles.more}>
              {more.map((item) => (
                <TitleCard
                  key={item.id}
                  title={item}
                  onOpen={onOpenTitle}
                  grid
                />
              ))}
            </ul>
          </section>
        )}
      </Modal.Body>
    </>
  );
};
