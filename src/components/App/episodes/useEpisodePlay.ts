import { useCallback, useEffect, useRef, useState } from "react";
import type { Episode } from "../../../api/addons";
import type { Room } from "../hooks/useRoom";
import { toast } from "../ui/toast";
import { failureText } from "./logic";

export interface EpisodeRequest {
  episode: Episode;
  mode: EpisodePlayCommand["mode"];
}

/**
 * Asks the server to play or queue an episode (CMD:episodePlay) and follows the answer. Lives in the control bar, not
 * in the list, so an answer that comes after the list was closed still shows (as a toast).
 */
export function useEpisodePlay(
  room: Room,
  opts: { open: boolean; onPlayed: () => void },
) {
  const { cmd } = room;
  const { episodePlay: answer, socketConnected } = room.state;
  const [pending, setPending] = useState<EpisodeRequest | null>(null);
  const [failed, setFailed] = useState<{
    episode: Episode;
    text: string;
  } | null>(null);
  const latest = useRef({ ...opts, pending });
  latest.current = { ...opts, pending };

  useEffect(() => {
    const { pending, open, onPlayed } = latest.current;
    if (
      !answer ||
      !pending ||
      answer.id !== pending.episode.id ||
      answer.mode !== pending.mode
    ) {
      return;
    }
    setPending(null);
    if (answer.status === "done") {
      if (answer.mode === "play") {
        onPlayed();
      }
      return;
    }
    const text = failureText(answer.reason, pending.episode);
    if (!text) {
      return;
    }
    if (open) {
      setFailed({ episode: pending.episode, text });
    } else {
      toast(text, { tone: "warning" });
    }
  }, [answer]);

  // The answer to a request from before a dropped connection never comes
  useEffect(() => {
    if (!socketConnected) {
      setPending(null);
    }
  }, [socketConnected]);
  // Reopening the list starts without the old message
  useEffect(() => {
    if (!opts.open) {
      setFailed(null);
    }
  }, [opts.open]);

  const request = useCallback(
    (episode: Episode, mode: EpisodeRequest["mode"]) => {
      setFailed(null);
      if (cmd.episodePlay({ id: episode.id, mode }) === false) {
        // Offline: nothing was asked, so no answer will come
        return;
      }
      setPending({ episode, mode });
    },
    [cmd],
  );
  return { pending, failed, request };
}

export type EpisodePlay = ReturnType<typeof useEpisodePlay>;
