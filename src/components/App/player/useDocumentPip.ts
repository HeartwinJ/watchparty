import { useCallback, useEffect, useRef, useState } from "react";
import {
  ElementMover,
  copyDocumentStyles,
  documentPipApi,
  forwardPlayerKeys,
  pipWindowSize,
} from "./documentPip";

/** Media events usePlayer watches on the page's document (volume boost); in the PiP window they fire there instead */
const MEDIA_EVENTS = ["loadedmetadata", "play", "emptied"];

export interface DocumentPip {
  /** Document Picture-in-Picture is available in this browser */
  supported: boolean;
  /** The open PiP window (PipView portals into its body), or null */
  window: Window | null;
  /** Opens the window (leaves fullscreen first). Must run from a click or key press. */
  open: () => Promise<void>;
  /** Closes the window; the video goes back into the page */
  close: () => void;
  /** PipView's slot: moves the <video> into it (el) or back into the page (null) */
  attach: (slot: Element | null) => void;
}

/**
 * The Document Picture-in-Picture window for the player (documentPip.ts). The window gets the page's styles and
 * forwards the player's keys; PipView (portaled into it) calls `attach` to move the real <video> in, and it goes back
 * to its place in the page when the window closes (its close button, "Back to tab", or `close()`), and when the player
 * unmounts.
 */
export function useDocumentPip(opts: {
  getVideo: () => HTMLMediaElement | null | undefined;
  /** Leaves fullscreen (the PiP window can't open over it) */
  exitFullscreen: () => Promise<void> | void;
  /** One of MEDIA_EVENTS fired on the video while it's in the PiP window */
  onMediaEvent?: () => void;
}): DocumentPip {
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const winRef = useRef<Window | null>(null);
  const moverRef = useRef<ElementMover | null>(null);
  const teardownRef = useRef<(() => void) | null>(null);
  const openingRef = useRef(false);

  const attach = useCallback((slot: Element | null) => {
    if (!slot) {
      moverRef.current?.restore();
      moverRef.current = null;
      return;
    }
    const video = optsRef.current.getVideo();
    if (!video) {
      return;
    }
    if (!moverRef.current) {
      moverRef.current = new ElementMover(video);
    }
    moverRef.current.moveTo(slot);
  }, []);

  const open = useCallback(async () => {
    const api = documentPipApi();
    const video = optsRef.current.getVideo() as HTMLVideoElement | null;
    if (!api || !video || winRef.current || openingRef.current) {
      return;
    }
    openingRef.current = true;
    try {
      await optsRef.current.exitFullscreen();
      const win = await api.requestWindow(
        pipWindowSize(video.videoWidth, video.videoHeight),
      );
      winRef.current = win;
      const doc = win.document;
      doc.title = document.title;
      const stopStyles = copyDocumentStyles(document, doc);
      const stopKeys = forwardPlayerKeys(win, window);
      const onMedia = () => optsRef.current.onMediaEvent?.();
      MEDIA_EVENTS.forEach((e) => doc.addEventListener(e, onMedia, true));
      const teardown = () => {
        if (teardownRef.current !== teardown) {
          return;
        }
        teardownRef.current = null;
        win.removeEventListener("pagehide", teardown);
        stopStyles();
        stopKeys();
        MEDIA_EVENTS.forEach((e) => doc.removeEventListener(e, onMedia, true));
        // Back into the page before React drops the window's content
        moverRef.current?.restore();
        moverRef.current = null;
        winRef.current = null;
        setPipWindow(null);
      };
      teardownRef.current = teardown;
      win.addEventListener("pagehide", teardown);
      setPipWindow(win);
    } catch (e) {
      console.warn(e);
    } finally {
      openingRef.current = false;
    }
  }, []);

  const close = useCallback(() => {
    const win = winRef.current;
    teardownRef.current?.();
    win?.close();
  }, []);

  // The player is going away: put the video back and close the window
  useEffect(() => close, [close]);

  return {
    supported: documentPipApi() !== null,
    window: pipWindow,
    open,
    close,
    attach,
  };
}
