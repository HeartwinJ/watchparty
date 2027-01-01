import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import styles from "./Player.module.css";

/**
 * A dark-glass player menu. Portalled into the player container (so it works in element fullscreen), or into the body
 * as a bottom sheet on a phone outside fullscreen (the inline player is too small there). Closes on Escape and on a
 * pointer down outside it (except on its own trigger, which toggles it); a sheet on a tap on its scrim.
 */
export function PlayerMenu(props: {
  open: boolean;
  onClose: () => void;
  /** Where to portal (the player container); null renders a bottom sheet in the body */
  target: HTMLElement | null;
  sheet: boolean;
  label: string;
  id: string;
  /** "drawer": as tall as the player, and its content scrolls itself (the episode list) */
  size?: "small" | "drawer" | "more";
  trigger?: React.RefObject<HTMLElement | null>;
  /** Closing it by a tap on nothing in particular moves the focus back to the trigger, as Escape always does */
  returnFocus?: boolean;
  children: React.ReactNode;
}) {
  const { open, onClose, trigger, returnFocus } = props;
  const ref = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  // Callers pass a new function on every render; that mustn't run the effect again, which moves the focus
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (
        ref.current?.contains(t) ||
        trigger?.current?.contains(t) ||
        // Closes on the click: without the scrim, the rest of the tap would press what's under it
        scrimRef.current === t
      ) {
        return;
      }
      closeRef.current();
      if (returnFocus) {
        // After the tap, which takes the focus away from wherever it is now
        const back = () => {
          document.removeEventListener("pointerdown", stop, true);
          if (document.activeElement === document.body) {
            trigger?.current?.focus();
          }
        };
        // No click came of it (a drag)
        const stop = () => document.removeEventListener("click", back, true);
        document.addEventListener("click", back, { capture: true, once: true });
        document.addEventListener("pointerdown", stop, {
          capture: true,
          once: true,
        });
      }
    };
    const onKey = (e: KeyboardEvent) => {
      // A field being edited reverts on Esc itself; the next Esc closes the menu
      const own = (e.target as Element).closest?.("[data-own-escape]");
      if (e.key === "Escape" && !own) {
        e.preventDefault();
        closeRef.current();
        trigger?.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    // Move focus into the menu so keyboard users land on the options (the checked one first)
    const first =
      ref.current?.querySelector<HTMLElement>('[aria-checked="true"]') ??
      ref.current?.querySelector<HTMLElement>("button, input");
    first?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, trigger, returnFocus]);

  if (!open) {
    return null;
  }
  const sheet = props.sheet;
  const menu = (
    <>
      {sheet && (
        <div
          ref={scrimRef}
          className={styles.sheetScrim}
          aria-hidden="true"
          onClick={() => {
            onClose();
            trigger?.current?.focus();
          }}
        />
      )}
      <div
        ref={ref}
        id={props.id}
        className={styles.menu}
        data-sheet={sheet}
        data-size={props.size}
        role="dialog"
        aria-label={props.label}
        // Clicks inside a menu must not reach the video's click-to-pause layer
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {props.children}
      </div>
    </>
  );
  const target = sheet ? document.body : props.target;
  return target ? createPortal(menu, target) : menu;
}
