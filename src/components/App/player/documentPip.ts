// Picture-in-picture with subtitles. Chrome/Edge 116+ (and newer Firefox) have Document Picture-in-Picture: a small
// always-on-top window with a document of its own, into which we move the real <video> plus our subtitle overlay and a
// few controls (PipView.tsx, useDocumentPip.ts). Elsewhere the button uses the video's native PiP, where only the
// browser's own captions can show, so the selected track is switched to "showing" while it lasts (HTML.setNativeCues).
import {
  resolveShortcut,
  trackControlFocus,
  type ShortcutAction,
} from "../logic/shortcuts";

/** The bits of `window.documentPictureInPicture` we use */
export interface DocumentPipApi {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  readonly window?: Window | null;
}

/** The Document Picture-in-Picture API, or null where the browser has none (Firefox, Safari, Chrome < 116) */
export function documentPipApi(win: Window = window): DocumentPipApi | null {
  const api = (win as { documentPictureInPicture?: DocumentPipApi })
    .documentPictureInPicture;
  return api && typeof api.requestWindow === "function" ? api : null;
}

/** Whether the <video>'s own picture-in-picture (requestPictureInPicture) is available */
export function supportsVideoPip(doc: Document = document): boolean {
  return Boolean(
    (doc as { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled,
  );
}

/**
 * Firefox's own picture-in-picture (the toggle over videos, the context menu, Ctrl+Shift+]) fires no events, and it
 * copies the "showing" text track's cues into its window. So there the selected track is always "showing" and the
 * page hides the browser's in-page rendering with `::cue` (Player.module.css `[data-native-cues]`), leaving our overlay.
 */
export function cuesAlwaysNative(userAgent: string = navigator.userAgent) {
  return /\bFirefox\//.test(userAgent) && !/\bSeamonkey\//i.test(userAgent);
}

/** Default PiP window width in CSS px; the height follows the video's aspect ratio */
export const PIP_WIDTH = 480;

/** The window size for a video of this size: PIP_WIDTH wide, its aspect ratio (16:9 until it's known), 160–480 high */
export function pipWindowSize(
  videoWidth: number,
  videoHeight: number,
): { width: number; height: number } {
  const ratio =
    videoWidth > 0 && videoHeight > 0 ? videoHeight / videoWidth : 9 / 16;
  const height = Math.round(
    Math.min(PIP_WIDTH, Math.max(160, PIP_WIDTH * ratio)),
  );
  return { width: PIP_WIDTH, height };
}

/** Copies one stylesheet into `to`: its rules as a <style>, or a <link> when they can't be read (cross-origin) */
function copySheet(sheet: CSSStyleSheet, to: Document): Element | null {
  try {
    const style = to.createElement("style");
    style.textContent = Array.from(sheet.cssRules, (r) => r.cssText).join("\n");
    return style;
  } catch {
    if (!sheet.href) {
      return null;
    }
    const link = to.createElement("link");
    link.rel = "stylesheet";
    link.href = sheet.href;
    return link;
  }
}

/**
 * Gives the PiP document the page's look: every stylesheet (CSS modules, Mantine, the --wp-* tokens), the <html>
 * attributes (Mantine's colour scheme) and stylesheets added later (lazily loaded chunks), until the returned stop
 * function is called.
 */
export function copyDocumentStyles(from: Document, to: Document): () => void {
  for (const attr of Array.from(from.documentElement.attributes)) {
    to.documentElement.setAttribute(attr.name, attr.value);
  }
  for (const sheet of Array.from(from.styleSheets)) {
    const copy = copySheet(sheet, to);
    if (copy) {
      to.head.append(copy);
    }
  }
  if (typeof MutationObserver === "undefined") {
    return () => {};
  }
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      r.addedNodes.forEach((node) => {
        const el = node as Element;
        if (el.nodeName === "STYLE") {
          to.head.append(to.importNode(el, true));
        } else if (
          el.nodeName === "LINK" &&
          (el as HTMLLinkElement).rel === "stylesheet"
        ) {
          const link = to.createElement("link");
          link.rel = "stylesheet";
          link.href = (el as HTMLLinkElement).href;
          to.head.append(link);
        }
      });
    }
  });
  observer.observe(from.head, { childList: true });
  return () => observer.disconnect();
}

/** Shortcuts that make sense with the video in the PiP window (not fullscreen, the chat or the overlay) */
const PIP_SHORTCUTS: ReadonlySet<ShortcutAction["type"]> = new Set([
  "togglePlay",
  "seekBy",
  "volumeBy",
  "toggleMute",
  "toggleCamera",
  "subtitleOffsetBy",
]);

/**
 * Re-dispatches the player's key presses in the PiP window on the page's window, where PlayerArea handles them
 * (Space/k, ←/→, ↑/↓, m, v, [ and ]; the keyup too, for holding Space). A key the page handled is prevented here
 * as well, so Space doesn't also press a button that was clicked (one focused with the keyboard keeps its keys). Returns the function that stops it.
 */
export function forwardPlayerKeys(from: Window, to: Window): () => void {
  const forward = (e: KeyboardEvent) => {
    const action = resolveShortcut(e);
    if (e.type === "keydown" && (!action || !PIP_SHORTCUTS.has(action.type))) {
      return;
    }
    if (e.type === "keyup" && e.key !== " ") {
      return;
    }
    const copy = new KeyboardEvent(e.type, {
      key: e.key,
      code: e.code,
      repeat: e.repeat,
      shiftKey: e.shiftKey,
      cancelable: true,
    });
    to.dispatchEvent(copy);
    if (copy.defaultPrevented) {
      e.preventDefault();
    }
  };
  const stopTracking = trackControlFocus(from.document);
  from.addEventListener("keydown", forward);
  from.addEventListener("keyup", forward);
  return () => {
    stopTracking();
    from.removeEventListener("keydown", forward);
    from.removeEventListener("keyup", forward);
  };
}

/**
 * Moves an element into another container (the PiP window) and back to exactly where it was. A comment node keeps its
 * place, so React, which still owns the element, finds its siblings where it left them. Moving a playing <video>
 * between documents doesn't reload or pause it, and keeps hls.js/dash.js (MSE) and Web Audio (volume boost) attached.
 */
export class ElementMover {
  private placeholder: Comment | null = null;
  private readonly el: Element;

  constructor(el: Element) {
    this.el = el;
  }

  get moved() {
    return this.placeholder !== null;
  }

  moveTo(target: Element) {
    if (!this.placeholder) {
      const parent = this.el.parentNode;
      if (!parent) {
        return;
      }
      this.placeholder = (this.el.ownerDocument ?? document).createComment(
        "picture-in-picture",
      );
      parent.insertBefore(this.placeholder, this.el);
    }
    target.prepend(this.el);
  }

  /** Puts the element back in its old place (no-op if it was never moved or already restored) */
  restore() {
    const placeholder = this.placeholder;
    if (!placeholder) {
      return;
    }
    this.placeholder = null;
    if (placeholder.parentNode) {
      placeholder.parentNode.replaceChild(this.el, placeholder);
    }
  }
}
