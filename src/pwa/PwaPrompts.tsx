import { useEffect, useState } from "react";
import { notifications } from "@mantine/notifications";
import { toast } from "../components/App/ui/toast";
import { applyUpdate, promptInstall, usePwa } from "./pwa";
import {
  NUDGE_DELAY_MS,
  decideInstallNudge,
  isIosSafari,
  readNudgeStore,
  writeNudgeStore,
  type NudgeKind,
} from "./installNudge";
import { deviceStorage } from "../utils/storage";

export const NUDGE_TOAST_ID = "wp-install-nudge";
export const UPDATE_TOAST_ID = "wp-update";

/** Running as an installed app (display-mode or iOS's navigator.standalone) */
export function isStandalone(win: Window = window): boolean {
  const mode = (q: string) => win.matchMedia?.(`(display-mode: ${q})`).matches;
  return (
    mode("standalone") ||
    mode("minimal-ui") ||
    mode("window-controls-overlay") ||
    (win.navigator as { standalone?: boolean }).standalone === true
  );
}

/**
 * The install nudge and the "newer version" toast (mounted once, inside the app view). The nudge waits a little after
 * the page opens, hides while a video plays in the room, and "Not now" snoozes it for 30 days on this device.
 */
export const PwaPrompts = () => {
  const pwa = usePwa();
  const [delayed, setDelayed] = useState(false);
  const [stored, setStored] = useState(() => readNudgeStore(deviceStorage));
  const [updateDismissed, setUpdateDismissed] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setDelayed(true), NUDGE_DELAY_MS);
    return () => window.clearTimeout(t);
  }, []);

  const nudge: NudgeKind = delayed
    ? decideInstallNudge({
        standalone: isStandalone() || pwa.installed,
        promptAvailable: pwa.installPrompt !== null,
        iosSafari: isIosSafari(
          navigator.userAgent,
          navigator.maxTouchPoints ?? 0,
        ),
        stored,
        now: Date.now(),
        room: pwa.room,
      })
    : "none";

  useEffect(() => {
    if (nudge === "none") {
      notifications.hide(NUDGE_TOAST_ID);
      return;
    }
    const notNow = {
      label: "Not now",
      onClick: () => {
        const next = {
          ...readNudgeStore(deviceStorage),
          dismissedAt: Date.now(),
        };
        writeNudgeStore(deviceStorage, next);
        setStored(next);
      },
    };
    if (nudge === "prompt") {
      toast("Open it from your home screen or dock, like any other app.", {
        id: NUDGE_TOAST_ID,
        title: "Install WatchParty as an app",
        duration: false,
        closable: false,
        actions: [
          {
            label: "Install",
            onClick: () => {
              void promptInstall().then((accepted) => {
                if (!accepted) {
                  notNow.onClick();
                }
              });
            },
          },
          notNow,
        ],
      });
    } else {
      toast(
        <>
          Tap <b>Share</b>, then <b>Add to Home Screen</b>.
        </>,
        {
          id: NUDGE_TOAST_ID,
          title: "Install WatchParty as an app",
          duration: false,
          closable: false,
          actions: [{ ...notNow, label: "Got it" }],
        },
      );
    }
  }, [nudge]);

  useEffect(
    () => () => {
      notifications.hide(NUDGE_TOAST_ID);
    },
    [],
  );

  useEffect(() => {
    if (!pwa.updateAvailable || updateDismissed) {
      return;
    }
    // Persistent and never automatic: someone may be in the middle of a movie
    toast("A newer version of WatchParty is available", {
      id: UPDATE_TOAST_ID,
      duration: false,
      action: { label: "Reload", onClick: applyUpdate },
      onDismiss: () => setUpdateDismissed(true),
    });
  }, [pwa.updateAvailable, updateDismissed]);

  return null;
};
