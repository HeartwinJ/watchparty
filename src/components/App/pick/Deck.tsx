import React, { useEffect, useRef, useState } from "react";
import { Button } from "@mantine/core";
import {
  IconBookmark,
  IconCheck,
  IconEye,
  IconMovie,
  IconX,
} from "@tabler/icons-react";
import { getMeta, isAbortError, type Meta } from "../../../api/addons";
import {
  canSaveForLater,
  cardFacts,
  keyVote,
  seasonsText,
  swipeVote,
} from "./logic";
import { isCatalogCard } from "../watchlist/logic";
import styles from "./Pick.module.css";

/** How long a card takes to fly off before the next one shows */
export const FLY_MS = 180;

const VOTE_LABEL: Record<PickVote, string> = {
  yes: "Yes",
  no: "No",
  seen: "Seen it",
  later: "Watch later",
};

/** Where a card flies off to for each answer */
const FLY_TRANSFORM: Record<PickVote, string> = {
  yes: "translateX(120%) rotate(12deg)",
  no: "translateX(-120%) rotate(-12deg)",
  seen: "translateY(80%)",
  later: "translateY(-80%)",
};

/** Metadata of catalog titles ("more info", seasons), kept for the page's lifetime */
const metaCache = new Map<string, Meta | null>();

/** Test helper */
export function clearPickMetaCache() {
  metaCache.clear();
}

/** The title's full metadata from the catalog: always for shows (seasons), for films only once `want` is set */
function useCardMeta(card: PickCard | undefined, want: boolean) {
  const key = card && isCatalogCard(card) ? card.id : null;
  const needed = Boolean(key) && (want || !card?.movie);
  const [meta, setMeta] = useState<Meta | null>(() =>
    key ? (metaCache.get(key) ?? null) : null,
  );
  useEffect(() => {
    setMeta(key ? (metaCache.get(key) ?? null) : null);
    if (!key || !needed || metaCache.has(key)) {
      return;
    }
    const ctrl = new AbortController();
    getMeta(card!.type!, key, ctrl.signal).then(
      (m) => {
        metaCache.set(key, m);
        setMeta(m);
      },
      (e) => {
        if (!isAbortError(e)) {
          metaCache.set(key, null);
        }
      },
    );
    return () => ctrl.abort();
    // card is identified by key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, needed]);
  return meta;
}

export function Poster({
  src,
  className,
}: {
  src: string | null;
  className: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className={`${className} ${styles.posterEmpty}`} aria-hidden="true">
        <IconMovie size={32} />
      </div>
    );
  }
  return (
    <img
      className={className}
      src={src}
      alt=""
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}

/** One title: poster, name, facts, genres, description and "more info" */
export function PickCardBody({
  card,
  meta,
  expanded,
  onToggleMore,
}: {
  card: PickCard;
  meta: Meta | null;
  expanded: boolean;
  onToggleMore?: () => void;
}) {
  const facts = cardFacts(card);
  const seasons = !card.movie && meta ? seasonsText(meta.seasons) : null;
  if (seasons) {
    facts.splice(card.year ? 2 : 1, 0, seasons);
  }
  if (card.movie && !card.runtime && meta?.runtime) {
    facts.push(meta.runtime);
  }
  const description =
    (expanded && meta?.description) || card.description || null;
  const genres = expanded && meta?.genres.length ? meta.genres : card.genres;
  const canExpand =
    Boolean(onToggleMore) && (isCatalogCard(card) || Boolean(card.description));
  return (
    <>
      <div className={styles.cardTop}>
        <Poster src={card.poster} className={styles.poster} />
        <div className={styles.cardText}>
          <h3 className={styles.cardName}>{card.name}</h3>
          {facts.length > 0 && (
            <div className={styles.facts}>{facts.join(" · ")}</div>
          )}
          {card.note && <span className={styles.note}>{card.note}</span>}
          {genres.length > 0 && (
            <div className={styles.genres}>
              {genres.map((g) => (
                <span key={g} className={styles.genre}>
                  {g}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
      {description && (
        <p className={styles.description} data-clamp={!expanded || undefined}>
          {description}
        </p>
      )}
      {canExpand && (
        <Button
          variant="subtle"
          size="compact-sm"
          className={styles.moreInfo}
          onClick={onToggleMore}
          onPointerDown={(e) => e.stopPropagation()}
          aria-expanded={expanded}
        >
          {expanded ? "Less info" : "More info"}
        </Button>
      )}
    </>
  );
}

type Drag = { x: number; y: number; dx: number; dy: number; id: number };

/**
 * The private deck: the top card can be dragged (right = yes, left = no, down = seen it, up = Watch later) or
 * answered with the buttons and ←/→/↓/↑. Watch later is only offered on catalog titles (`canSaveForLater`). A card
 * flies off before `onVote` takes it away.
 */
export function Deck({
  cards,
  onVote,
  canSave = true,
}: {
  cards: PickCard[];
  onVote: (id: string, vote: PickVote) => void;
  /** Whether this person has a Watch later list (accounts; guests don't) */
  canSave?: boolean;
}) {
  const top = cards[0];
  const next = cards[1];
  const [drag, setDrag] = useState<Drag | null>(null);
  const [leaving, setLeaving] = useState<{
    id: string;
    vote: PickVote;
  } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const meta = useCardMeta(top, expanded);
  const timer = useRef(0);

  useEffect(() => {
    setExpanded(false);
    setDrag(null);
  }, [top?.id]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const later = Boolean(canSave && top && canSaveForLater(top));
  const vote = (v: PickVote) => {
    if (!top || leaving || (v === "later" && !later)) {
      return;
    }
    setLeaving({ id: top.id, vote: v });
    setDrag(null);
    const id = top.id;
    timer.current = window.setTimeout(() => {
      setLeaving(null);
      onVote(id, v);
    }, FLY_MS);
  };
  const voteRef = useRef(vote);
  voteRef.current = vote;
  const laterRef = useRef(later);
  laterRef.current = later;

  // ← no, → yes, ↓ seen it, ↑ Watch later (not while typing somewhere)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // Only from inside this dialog (focus is trapped there), not from another one or the player
      const inDialog =
        target === document.body ||
        Boolean(target?.closest?.("[data-pick-dialog]"));
      if (
        !inDialog ||
        e.defaultPrevented ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        target?.closest("input, textarea, [contenteditable='true']")
      ) {
        return;
      }
      const v = keyVote(e.key, laterRef.current);
      if (v) {
        e.preventDefault();
        voteRef.current(v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!top) {
    return null;
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (leaving || (e.pointerType === "mouse" && e.button !== 0)) {
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setDrag({ x: e.clientX, y: e.clientY, dx: 0, dy: 0, id: e.pointerId });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) {
      return;
    }
    setDrag({ ...drag, dx: e.clientX - drag.x, dy: e.clientY - drag.y });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) {
      return;
    }
    const width = cardRef.current?.getBoundingClientRect().width || 360;
    const v = swipeVote(drag.dx, drag.dy, width, later);
    if (v) {
      vote(v);
    } else {
      setDrag(null);
    }
  };

  const width = cardRef.current?.getBoundingClientRect().width || 360;
  const pending = drag ? swipeVote(drag.dx, drag.dy, width, later) : null;
  const fly = leaving?.id === top.id ? leaving.vote : null;
  const transform = fly
    ? FLY_TRANSFORM[fly]
    : drag
      ? // Up only on cards that can go on Watch later
        `translate(${drag.dx}px, ${later ? drag.dy : Math.max(0, drag.dy)}px) rotate(${drag.dx / 20}deg)`
      : undefined;
  const stamp = fly ?? pending;

  return (
    <>
      <div className={styles.deck}>
        {next && (
          <div className={styles.card} data-under key={next.id} aria-hidden>
            <PickCardBody card={next} meta={null} expanded={false} />
          </div>
        )}
        <div
          ref={cardRef}
          key={top.id}
          className={styles.card}
          data-dragging={drag ? true : undefined}
          style={{ transform, opacity: fly ? 0 : undefined }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => setDrag(null)}
          role="group"
          aria-roledescription="card"
          aria-label={top.name}
          data-testid="pick-card"
        >
          <PickCardBody
            card={top}
            meta={meta}
            expanded={expanded}
            onToggleMore={() => setExpanded((x) => !x)}
          />
          {stamp && (
            <span className={styles.stamp} data-vote={stamp}>
              {VOTE_LABEL[stamp]}
            </span>
          )}
        </div>
      </div>
      <div className={styles.voteButtons}>
        <Button
          variant="default"
          color="gray"
          leftSection={<IconX size={18} />}
          onClick={() => vote("no")}
        >
          No
        </Button>
        <Button
          variant="default"
          color="gray"
          leftSection={<IconEye size={18} />}
          onClick={() => vote("seen")}
        >
          Seen it
        </Button>
        {later && (
          <Button
            variant="default"
            color="gray"
            leftSection={<IconBookmark size={18} />}
            onClick={() => vote("later")}
          >
            Watch later
          </Button>
        )}
        <Button
          leftSection={<IconCheck size={18} />}
          onClick={() => vote("yes")}
        >
          Yes
        </Button>
      </div>
      <div className={styles.hint}>
        {later
          ? "Swipe, or use ← no · → yes · ↑ watch later · ↓ seen it."
          : "Swipe, or use ← no · → yes · ↓ seen it."}{" "}
        Your answers stay private.
      </div>
    </>
  );
}
