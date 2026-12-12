import { Button } from "@mantine/core";
import { IconBookmark, IconBookmarkFilled } from "@tabler/icons-react";

/** "Watch later" / "On Watch later": saves a title to the room's list, or takes it off again */
export function WatchLaterButton({
  saved,
  onToggle,
  name,
  size = "compact-sm",
}: {
  saved: boolean;
  onToggle: () => void;
  /** The title, for screen readers */
  name: string;
  size?: string;
}) {
  return (
    <Button
      size={size}
      variant={saved ? "light" : "default"}
      leftSection={
        saved ? <IconBookmarkFilled size={14} /> : <IconBookmark size={14} />
      }
      aria-pressed={saved}
      aria-label={
        saved ? `Remove ${name} from Watch later` : `Save ${name} for later`
      }
      onClick={onToggle}
    >
      {saved ? "On Watch later" : "Watch later"}
    </Button>
  );
}
