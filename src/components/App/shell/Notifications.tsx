// Notifications UI (RoomSettings.notifications): the one-time "Get notified…?" prompt and the per-device switch in
// the settings modal. The logic is in hooks/useRoomNotifications.ts and utils/notifications.ts.
import { useEffect, useRef } from "react";
import { Switch } from "@mantine/core";
import { useNotifyChoice } from "../hooks/useRoomNotifications";
import type { NotifyStatus } from "../../../utils/notifications";
import { toast } from "../ui/toast";
import styles from "./Shell.module.css";

/** How long after connecting the prompt waits (so it doesn't compete with the room loading) */
const PROMPT_DELAY_MS = 2500;

export const DENIED_HELP =
  "Your browser is blocking notifications for this site. To allow them, click the icon next to the address bar (site settings) and set Notifications to Allow.";

/**
 * Shows the prompt once per page load while the room has notifications on and this device hasn't decided yet.
 * Only "Turn on" asks the browser for permission.
 */
export function useNotificationPrompt(
  status: NotifyStatus,
  connected: boolean,
) {
  const { turnOn, turnOff } = useNotifyChoice();
  const asked = useRef(false);
  useEffect(() => {
    if (status !== "ask" || !connected || asked.current) {
      return;
    }
    const timer = window.setTimeout(() => {
      asked.current = true;
      toast("Get notified when this tab is in the background?", {
        id: "wp-notify-ask",
        title: "Notifications",
        duration: 20_000,
        actions: [
          {
            label: "Turn on",
            onClick: async () => {
              await turnOn();
              if (window.Notification?.permission === "denied") {
                toast(DENIED_HELP, { id: "wp-notify-ask", tone: "warning" });
              }
            },
          },
          { label: "Not now", onClick: turnOff },
        ],
      });
    }, PROMPT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [status, connected, turnOn, turnOff]);
}

/** The per-device switch, shown in "On this device" while the room has notifications on */
export const NotificationSetting = ({ status }: { status: NotifyStatus }) => {
  const { turnOn, turnOff } = useNotifyChoice();
  if (status === "off") {
    return null;
  }
  const description =
    status === "denied"
      ? DENIED_HELP
      : status === "unsupported"
        ? "This browser can't show notifications here; the tab title still counts new messages."
        : "This room notifies you about messages, people joining and what's playing while this tab is in the background. The tab title counts new messages.";
  return (
    <Switch
      labelPosition="left"
      classNames={{ root: styles.switchRow, body: styles.switchBody }}
      label="Notify me on this device"
      description={description}
      checked={
        status === "on" || status === "denied" || status === "unsupported"
      }
      onChange={(e) => (e.currentTarget.checked ? turnOn() : turnOff())}
    />
  );
};
