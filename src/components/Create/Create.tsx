import { useEffect, useRef, useState } from "react";
import { Button, Loader } from "@mantine/core";
import { IconAlertTriangle, IconRefresh } from "@tabler/icons-react";
import { navigate } from "../../router";
import { createRoom, RoomLimitError } from "../../utils/rooms";
import { StatusPage, statusStyles } from "../StatusPage/StatusPage";

/** /create?video=URL: makes a room (optionally preloading a video) and replaces this page with it. */
export const Create = () => {
  /** Why there's no room */
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const started = useRef(-1);

  useEffect(() => {
    // Guard against StrictMode's double effect creating two rooms
    if (started.current === attempt) {
      return;
    }
    started.current = attempt;
    const video =
      new URLSearchParams(window.location.search).get("video") ?? undefined;
    createRoom({ video, replace: true }).catch((e) => {
      console.error(e);
      setFailed(
        e instanceof RoomLimitError
          ? e.message
          : "The server didn't respond. Check your connection and try again.",
      );
    });
  }, [attempt]);

  if (failed) {
    return (
      <StatusPage
        icon={<IconAlertTriangle size={22} color="var(--wp-danger)" />}
        title="Couldn't create a room"
        actions={
          <>
            <Button
              leftSection={<IconRefresh size={16} />}
              onClick={() => {
                setFailed(null);
                setAttempt((a) => a + 1);
              }}
            >
              Try again
            </Button>
            <Button variant="default" onClick={() => navigate("/")}>
              Go home
            </Button>
          </>
        }
      >
        <p className={statusStyles.text}>{failed}</p>
      </StatusPage>
    );
  }
  return (
    <StatusPage>
      <div className={statusStyles.center} role="status">
        <Loader size="sm" />
        Creating your room…
      </div>
    </StatusPage>
  );
};
