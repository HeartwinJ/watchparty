import React, { useEffect } from "react";
import { Button, Loader } from "@mantine/core";
import {
  IconAlertTriangle,
  IconHome,
  IconRefresh,
  IconWifiOff,
} from "@tabler/icons-react";
import { navigate } from "../../router";
import { ScreenShareModal } from "../Modal/ScreenShareModal";
import { FileShareModal } from "../Modal/FileShareModal";
import { FileNameSearch } from "./subtitleSearch/FileNameSearch";
import { SubtitleSearch } from "./subtitleSearch/SubtitleSearch";
import type { Room } from "./hooks/useRoom";
import { toast } from "./ui/toast";
import { useAuth } from "../AuthGate/AuthGate";
import styles from "./shell/Shell.module.css";

/**
 * The share/subtitle modals (owned by the player and picker work), the loading and error overlays, the
 * reconnecting banner, and toasts for the server's error/success messages.
 */
export const RoomMessages = ({ room }: { room: Room }) => {
  const { state, store } = room;
  const canGoHome = useAuth().role === "account";

  // The same message again replaces its toast, which then stays for its full time
  useEffect(() => {
    if (state.errorMessage) {
      toast(state.errorMessage, {
        tone: "danger",
        id: `wp-message-${state.errorMessage}`,
      });
    }
  }, [state.errorMessage, state.errorMessageCount]);
  useEffect(() => {
    if (state.successMessage) {
      toast(state.successMessage, {
        tone: "success",
        id: `wp-message-${state.successMessage}`,
      });
    }
  }, [state.successMessage, state.successMessageCount]);

  return (
    <React.Fragment>
      {state.isScreenShareModalOpen && (
        <ScreenShareModal
          closeModal={() => store.set({ isScreenShareModalOpen: false })}
          startScreenShare={room.share.startScreenShare}
        />
      )}
      {state.isFileShareModalOpen && (
        <FileShareModal
          closeModal={() => store.set({ isFileShareModalOpen: false })}
          startFileShare={room.share.startFileShare}
        />
      )}
      <FileNameSearch
        opened={state.isSubtitleModalOpen}
        onClose={() => store.set({ isSubtitleModalOpen: false })}
        onBack={() =>
          store.set({ isSubtitleModalOpen: false, isSubtitleSearchOpen: true })
        }
        initialQuery={
          room.getMediaDisplayName(state.roomMedia).split("/").slice(-1)[0]
        }
        setRoomSubtitle={room.cmd.setSubtitle}
      />
      <SubtitleSearch
        opened={state.isSubtitleSearchOpen}
        onClose={() => store.set({ isSubtitleSearchOpen: false })}
        mediaUrl={state.roomMedia}
        videoMeta={state.videoMeta}
        setRoomSubtitle={room.cmd.setSubtitle}
        openFileNameSearch={room.subtitles.openModal}
      />
      {state.warningMessage && !state.overlayMsg && (
        <div className={styles.banner} role="status">
          <IconWifiOff size={16} aria-hidden="true" />
          {state.warningMessage}
        </div>
      )}
      {state.connection === "starting" && !state.overlayMsg && (
        <div className={styles.overlay} role="status" aria-live="polite">
          <Loader size="md" />
          <div className={styles.overlayText}>Joining the room…</div>
        </div>
      )}
      {state.overlayMsg && (
        <div className={styles.overlay}>
          <div
            className={styles.errorCard}
            role="alertdialog"
            aria-labelledby="room-error-title"
          >
            <IconAlertTriangle
              size={28}
              className={styles.errorIcon}
              aria-hidden="true"
            />
            <h2 id="room-error-title" className={styles.errorTitle}>
              {state.overlayMsg}
            </h2>
            <p className={styles.errorText}>
              Check your connection, then try again.
            </p>
            <div className={styles.errorActions}>
              <Button
                leftSection={<IconRefresh size={16} />}
                onClick={() => window.location.reload()}
                data-autofocus
              >
                Try again
              </Button>
              {/* For guests Home is only the owner's login */}
              {canGoHome && (
                <Button
                  variant="default"
                  leftSection={<IconHome size={16} />}
                  onClick={() => navigate("/")}
                >
                  Go home
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </React.Fragment>
  );
};
