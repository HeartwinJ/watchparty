// The player through the real useRoom, store and commands: what an action does here and in the room, when drift is
// left alone, what a ghost can't do, and what happens at a video's end.
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MOVIE, openRoom, type OpenRoom } from "../../../test/roomHarness";

beforeEach(() => {
  window.localStorage.clear();
  // Play directly: no probing
  window.localStorage.setItem("wp-auto-convert", "0");
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const at = (r: OpenRoom, mine: number, bob: number) =>
  r.receive("REC:tsMap", { [r.me]: mine, bob });

async function playing(
  host: Partial<HostState> = {},
  role: "host" | "ghost" = "host",
) {
  const r = await openRoom({ role });
  await r.play(host, 100);
  r.video.at(10);
  r.clearSent();
  return r;
}

describe("keeping up with the others", () => {
  it("isn't tried while the next video loads: no seek, no speed change", async () => {
    const r = await playing();
    await r.receive("REC:host", {
      ...{ videoTS: 0, subtitle: "", paused: false, loop: false },
      ...{ video: "https://media.example.com/b.mp4", playbackRate: 1 },
    });
    const before = r.video.el.currentTime;
    await at(r, 1, 50);
    await at(r, 1, 2);
    expect(r.video.el.currentTime).toBe(before);
    expect(r.video.el.playbackRate).toBe(1);
  });

  it("isn't tried while buffering, and a correction under way ends at the room's speed", async () => {
    const r = await playing({ playbackRate: 1.5 });
    await at(r, 10, 11);
    expect(r.video.el.playbackRate).toBeGreaterThan(1.5);
    await r.does((room) => {
      room.player.setWaiting(true);
      room.player.checkStall();
    });
    await act(async () => vi.advanceTimersByTime(2000));
    await r.does((room) => room.player.checkStall());
    expect(r.state().buffering).toBe(true);
    await at(r, 10, 30);
    expect(r.video.el.currentTime).toBe(10);
    expect(r.video.el.playbackRate).toBe(1.5);
    r.video.at(10.5);
    await r.does((room) => room.player.setWaiting(false));
    await at(r, 10, 30);
    expect(r.video.el.currentTime).toBe(30);
  });

  it("starts fresh after I seek: a correction from before it ends", async () => {
    const r = await playing();
    await at(r, 10, 11);
    expect(r.video.el.playbackRate).toBeGreaterThan(1);
    await r.does((room) => room.player.roomSeek(60));
    // Close enough not to start correcting, but not to end a correction
    await at(r, 60, 60.25);
    expect(r.video.el.playbackRate).toBe(1);
    expect(r.state().syncStatus).toEqual({ kind: "in-sync" });
  });

  it("without a position of our own yet there's nothing to correct", async () => {
    const r = await playing();
    await r.receive("REC:tsMap", { bob: 90 });
    expect(r.video.el.currentTime).toBe(10);
  });
});

describe("what I press", () => {
  it("seeking also ends the time where an early end doesn't count (a skipped intro)", async () => {
    const r = await playing();
    await r.receive("REC:introSkip", { seconds: 120 });
    expect(r.state().introSkipStart).toBe(120);
    await r.does((room) => room.player.roomSeek(5));
    expect(r.state().introSkipStart).toBeNull();
  });

  it("volume stays within 0..1, also once a call talks over it", async () => {
    const r = await playing();
    const { player } = r.room();
    player.localSetVolume(3);
    expect(r.video.el.volume).toBe(1);
    player.html().setDuck(0.25);
    expect(r.video.el.volume).toBe(0.25);
    player.html().setDuck(1);
    player.localSetVolume(-1);
    expect(r.video.el.volume).toBe(0);
  });

  it("seeking past the end stays just before it, and before the start is the start", async () => {
    const r = await playing();
    await r.does((room) => room.player.roomSeekBy(500));
    await r.does((room) => room.player.roomSeekBy(-500));
    expect(r.sent("CMD:seek")).toEqual([[99.9], [0]]);
  });
});

describe("a ghost", () => {
  it("changes nothing with any player action, not even on its own screen", async () => {
    const r = await playing({ paused: false }, "ghost");
    for (const press of [
      (p: any) => p.roomPause(),
      (p: any) => p.roomTogglePlay(),
      (p: any) => p.roomSeek(50),
      (p: any) => p.roomSeekBy(20),
      (p: any) => p.roomSetPlaybackRate(2),
      (p: any) => p.roomSetPlaybackRate(2, { hold: true }),
      (p: any) => p.roomSetLoop(true),
    ]) {
      await r.does((room) => press(room.player));
      expect(r.video.el).toMatchObject({ paused: false, playbackRate: 1 });
      expect(r.video.el.currentTime).toBe(10);
      expect(r.state().roomPaused).toBe(false);
      expect(r.state().roomLoop).toBe(false);
    }
    await r.receive("REC:pause");
    await r.does((room) => room.player.roomPlay());
    expect(r.video.el.paused).toBe(true);
    expect(r.state().roomPaused).toBe(true);
    expect(r.socket().emitted).toEqual([]);
  });

  it("offline, still only watches", async () => {
    const r = await playing({}, "ghost");
    await r.drop();
    await r.does((room) => room.player.roomSetPlaybackRate(2));
    expect(r.video.el.playbackRate).toBe(1);
    expect(r.state().roomPlaybackRate).toBe(1);
  });

  it("keeps its own controls: volume and mute", async () => {
    const r = await playing({}, "ghost");
    await r.does((room) => room.player.localSetVolume(0.5));
    await r.does((room) => room.player.localSetMute(true));
    expect(r.video.el).toMatchObject({ volume: 0.5, muted: true });
  });
});

describe("at the end", () => {
  const end = async (r: OpenRoom) => {
    await act(async () => r.video.end());
    await r.does((room) => room.player.onVideoEnded(MOVIE));
  };

  it("with nothing after it, it stops: paused, and nothing is sent", async () => {
    const r = await playing();
    await end(r);
    expect(r.state().roomPaused).toBe(true);
    expect(r.socket().emitted).toEqual([]);
  });

  it("with a queue it's paused until the server starts the next one", async () => {
    const r = await playing();
    await r.receive("playlist", [
      { url: "https://h/2.mp4", name: "2", channel: "", duration: 0, type: "" },
    ]);
    await end(r);
    expect(r.state().roomPaused).toBe(true);
    expect(r.sent("CMD:playlistNext")).toEqual([[MOVIE]]);
  });

  it("looping starts it again at 0", async () => {
    const r = await playing({ loop: true });
    await end(r);
    expect(r.video.el.currentTime).toBe(0);
    expect(r.video.el.paused).toBe(false);
    expect(r.state().roomPaused).toBe(false);
  });

  it("an episode asks for the next one", async () => {
    const r = await playing();
    await r.receive("REC:videoMeta", { type: "series", id: "tt1:1:1" });
    await end(r);
    expect(r.sent("CMD:nextEpisode")).toEqual([
      [{ action: "ended", url: MOVIE }],
    ]);
  });
});
