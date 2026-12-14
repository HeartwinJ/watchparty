import { useEffect, useState } from "react";
import { IconArrowBackUp } from "@tabler/icons-react";
import type { Room } from "../hooks/useRoom";
import { SPONSOR_SKIP_NOTICE_MS, sponsorSkipText } from "../logic/sponsorBlock";
import styles from "../introSkip/IntroSkipNotice.module.css";

/** Whether the "Skipped sponsor" notice is up (the intro notice makes way for it) */
export function showSponsorSkipNotice(
  info: { at: number } | null,
  now: number,
): boolean {
  return Boolean(info && now - info.at < SPONSOR_SKIP_NOTICE_MS);
}

/**
 * "Skipped sponsor (0:32) · Undo": shown to everyone for a few seconds after the room skipped a SponsorBlock segment
 * (REC:sponsorSkip). Undo takes everyone back to the segment's start, and the room won't skip it again. Render it
 * inside PlayerArea so it lives in the fullscreen element. Ghosts see it without the button.
 */
export function SponsorSkipNotice({ room }: { room: Room }) {
  const { sponsorSkip, ghost } = room.state;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!sponsorSkip) {
      return;
    }
    const left = SPONSOR_SKIP_NOTICE_MS - (Date.now() - sponsorSkip.at);
    const id = window.setTimeout(
      () => setTick((n) => n + 1),
      Math.max(0, left) + 50,
    );
    return () => window.clearTimeout(id);
  }, [sponsorSkip]);
  if (!sponsorSkip || !showSponsorSkipNotice(sponsorSkip, Date.now())) {
    return null;
  }
  return (
    <SponsorSkipNoticeView
      info={sponsorSkip}
      onUndo={ghost ? undefined : () => room.cmd.sponsorUndo(sponsorSkip.uuid)}
    />
  );
}

/** The notice itself (testable without a room) */
export function SponsorSkipNoticeView(props: {
  info: SponsorSkipInfo;
  onUndo?: () => void;
}) {
  return (
    <SkipNoticeView text={sponsorSkipText(props.info)} onUndo={props.onUndo} />
  );
}

/** "Skipped … · Undo", shared by the SponsorBlock and episode skip notices (the intro notice's spot and styles) */
export function SkipNoticeView(props: { text: string; onUndo?: () => void }) {
  return (
    <div
      className={styles.notice}
      role="status"
      // Clicks here shouldn't reach the player's tap/click handling
      onPointerUp={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <span className={styles.text}>{props.text}</span>
      {props.onUndo && (
        <>
          <span className={styles.dot} aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            className={styles.action}
            onClick={props.onUndo}
          >
            <IconArrowBackUp size={14} aria-hidden="true" />
            Undo
          </button>
        </>
      )}
    </div>
  );
}
