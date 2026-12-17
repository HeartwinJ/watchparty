import React, { useState } from "react";
import { Button, TextInput } from "@mantine/core";
import { IconLink, IconPlus, IconUserPlus } from "@tabler/icons-react";
import { examples } from "../../utils/examples";
import {
  NotRoomHostError,
  RoomLimitError,
  createRoom,
  deleteRoom,
  roomDisplayName,
} from "../../utils/rooms";
import { createInviteLink } from "../../utils/auth";
import { useAuth } from "../AuthGate/AuthGate";
import {
  formatVisitedAgo,
  readRecentRooms,
  removeRecentRoom,
  type RecentRoom,
} from "../../utils/recentRooms";
import { DeleteRoomModal } from "../DeleteRoomModal/DeleteRoomModal";
import { isHttp } from "../../utils/utils";
import { AppBar } from "../AppBar/AppBar";
import { mediaKindLabel } from "../App/shell/roomInfo";
import { toast } from "../App/ui/toast";
import { copyInviteLink } from "../App/shell/invite";
import { ContinueWatching } from "./ContinueWatching";
import { WatchLater } from "./WatchLater";
import { MyRooms } from "./MyRooms";
import { RoomRow } from "./RoomRow";
import { showYourRooms } from "../../utils/myRooms";
import styles from "./Home.module.css";

/** Easter egg: the YouTube "Try" chip doesn't fill in its link, it starts a room playing this right away */
export const RICK_ROLL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

const TRY_LINKS = [
  { label: "YouTube", url: RICK_ROLL },
  { label: "HLS", url: examples.find((e) => e.url.includes(".m3u8"))?.url },
  { label: "WebM", url: examples.find((e) => e.url.endsWith(".webm"))?.url },
  { label: "DASH", url: examples.find((e) => e.url.includes(".mpd"))?.url },
].filter((t): t is { label: string; url: string } => Boolean(t.url));

/**
 * Home: start a room, paste a link to start one playing it, continue watching (server-side history) and rooms:
 * with accounts, the account's rooms from the server (MyRooms: the same on every device); in open mode, where
 * everyone is the same account, this device's recent rooms (localStorage).
 */
export const Home = () => {
  const { authRequired } = useAuth();
  const [starting, setStarting] = useState(false);
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecentRoom[]>(() => readRecentRooms());
  // Every recent room has a delete button; the server only lets the host (or the platform owner) delete it
  const [toDelete, setToDelete] = useState<RecentRoom | null>(null);
  const [deleting, setDeleting] = useState(false);
  const confirmDelete = async () => {
    if (!toDelete || deleting) {
      return;
    }
    setDeleting(true);
    try {
      if (!(await deleteRoom(toDelete.roomId))) {
        throw new Error("delete failed");
      }
      setRecent(removeRecentRoom(toDelete.roomId));
      toast("Room deleted.");
      setToDelete(null);
    } catch (e) {
      console.error(e);
      toast(
        e instanceof NotRoomHostError
          ? e.message
          : "Couldn't delete the room. Try again in a moment.",
        { tone: "danger" },
      );
    } finally {
      setDeleting(false);
    }
  };

  const start = async (video?: string) => {
    if (starting) {
      return;
    }
    setStarting(true);
    try {
      await createRoom({ video });
    } catch (e) {
      console.error(e);
      if (e instanceof RoomLimitError) {
        showYourRooms();
      }
      toast(
        e instanceof RoomLimitError
          ? e.message
          : "Couldn't create a room. Try again in a moment.",
        { tone: "danger", id: "wp-create-room" },
      );
      setStarting(false);
    }
  };

  const trimmed = link.trim();
  const isLink = isHttp(trimmed) && /^https?:\/\/\S+$/.test(trimmed);
  const detected = isLink ? mediaKindLabel(trimmed) : "";

  const onPaste = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed) {
      setLinkError("Paste a link first.");
      return;
    }
    if (!isLink) {
      setLinkError(
        "That doesn't look like a link. To search, start a room and press /.",
      );
      return;
    }
    void start(trimmed);
  };

  return (
    <div className={styles.page}>
      <AppBar onNewRoom={() => start()} />
      <main className={styles.home}>
        <section className={styles.hero}>
          <div className={styles.heroMain}>
            <h1>Watch together.</h1>
            <p>
              Start a room, send the link, press play. Everyone stays in sync.
            </p>
            <Button
              size="lg"
              h={48}
              className={styles.cta}
              leftSection={<IconPlus size={18} />}
              loading={starting && !trimmed}
              onClick={() => start()}
            >
              Start a room
            </Button>
            <InviteSomeone />
          </div>
          <form className={styles.heroPaste} onSubmit={onPaste} noValidate>
            <h2 id="paste-title">Or paste a link to start right away</h2>
            <TextInput
              size="lg"
              radius="md"
              aria-labelledby="paste-title"
              placeholder="YouTube, .m3u8 or video URL"
              value={link}
              onChange={(e) => {
                setLink(e.currentTarget.value);
                setLinkError(null);
              }}
              error={linkError}
              leftSection={<IconLink size={18} />}
              rightSectionWidth={84}
              rightSection={
                <Button
                  type="submit"
                  size="compact-sm"
                  variant={isLink ? "filled" : "light"}
                  loading={starting && Boolean(trimmed)}
                >
                  Start
                </Button>
              }
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
            />
            <div className={styles.detect} aria-live="polite">
              {detected ? (
                <>
                  <span className={styles.badge}>{detected}</span>
                  Opens a new room playing this link.
                </>
              ) : (
                "Opens a new room playing this link."
              )}
            </div>
            <div className={styles.chips}>
              <span>Try:</span>
              {TRY_LINKS.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  onClick={() => {
                    if (t.url === RICK_ROLL) {
                      void start(RICK_ROLL);
                      return;
                    }
                    setLink(t.url);
                    setLinkError(null);
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </form>
        </section>

        <ContinueWatching />
        <WatchLater />

        {authRequired ? (
          <MyRooms />
        ) : (
          <>
            <section aria-labelledby="recent-title">
              <div className={styles.secHead}>
                <h2 id="recent-title">Recent rooms</h2>
                <span>On this device</span>
              </div>
              {recent.length === 0 ? (
                <div className={styles.emptyRooms}>
                  Rooms you join show up here, so you can hop back in.
                </div>
              ) : (
                <ul className={styles.rooms}>
                  {recent.map((r) => (
                    <RoomRow
                      key={r.roomId}
                      roomId={r.roomId}
                      name={roomDisplayName(r.roomId, r.roomTitle)}
                      sub={r.lastTitle || "Nothing played yet"}
                      when={formatVisitedAgo(r.visitedAt)}
                      onDelete={() => setToDelete(r)}
                    />
                  ))}
                </ul>
              )}
            </section>
            <DeleteRoomModal
              opened={toDelete !== null}
              roomName={
                toDelete
                  ? roomDisplayName(toDelete.roomId, toDelete.roomTitle)
                  : ""
              }
              busy={deleting}
              onCancel={() => setToDelete(null)}
              onConfirm={confirmDelete}
            />
          </>
        )}
      </main>
    </div>
  );
};

/**
 * Platform owner (with accounts on): creates a single-use invite link (7 days) and copies it. A shortcut; the admin
 * page's Users tab lists and revokes invites.
 */
const InviteSomeone = () => {
  const { authRequired, user } = useAuth();
  const [busy, setBusy] = useState(false);
  if (!authRequired || !user?.platformOwner) {
    return null;
  }
  const invite = async () => {
    setBusy(true);
    try {
      const { url } = await createInviteLink();
      await copyInviteLink(
        url,
        "Invite link copied. It works once, for 7 days.",
      );
    } catch (e) {
      console.error(e);
      toast("Couldn't create an invite. Try again in a moment.", {
        tone: "danger",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      variant="default"
      size="lg"
      h={48}
      ml="sm"
      leftSection={<IconUserPlus size={18} />}
      loading={busy}
      onClick={invite}
    >
      Invite someone
    </Button>
  );
};
