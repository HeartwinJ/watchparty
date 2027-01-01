// SourcePicker mounted in a room: the room-wide "can't play this stream" toasts and their actions, the palette
// following useRoomUi(), and the remaining picker actions (named queue items, stop sharing, sharing by me).
import { act, cleanup, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Room } from "../hooks/useRoom";
import { getConvertStatus } from "../hooks/useConvert";
import {
  getAttachedDisplayName,
  getMediaDisplayName,
  withDisplayName,
} from "../logic/media";
import { loadRecents } from "./pickerLogic";
import { show, stream } from "./fixtures";
import { Providers } from "../../../test/renderRoom";

const transcodeSupported = vi.fn(() => true);

vi.mock("../../../utils/clientTranscode", () => ({
  isClientTranscodeSupported: () => transcodeSupported(),
}));

const toastMock = vi.fn();

vi.mock("../ui/toast", () => ({ toast: (...a: unknown[]) => toastMock(...a) }));

vi.mock("./useAutoSubtitles", () => ({ useAutoSubtitles: () => {} }));

vi.mock("./PickerPalette", () => ({
  PickerPalette: (p: { opened: boolean; mode: string; target: unknown }) => (
    <div data-testid="palette">
      {p.opened ? `open:${p.mode}:${JSON.stringify(p.target)}` : "closed"}
    </div>
  ),
}));

const { SourcePicker, usePickerActions } = await import("./SourcePicker");

const { fakeRoom, renderUi } = await import("../../../test/renderRoom");

const { useRoomUi } = await import("../ui/RoomUi");

beforeEach(() => {
  toastMock.mockClear();
  transcodeSupported.mockReturnValue(true);
});

afterEach(() => cleanup());

const meta = {
  source: "aiostreams",
  type: "series",
  id: "tt1:1:2",
  imdbId: "tt1",
  season: 1,
  episode: 2,
  title: "Show",
  episodeTitle: null,
  poster: null,
  bingeGroup: null,
} as unknown as VideoMeta;

let ui: ReturnType<typeof useRoomUi>;

const Grab = () => {
  ui = useRoomUi();
  return null;
};

function mount(over: Parameters<typeof fakeRoom>[0]) {
  const room = fakeRoom(over);
  const video = { currentTime: 42 };
  room.player.html.mockReturnValue({ getVideoEl: () => video } as any);
  const r = renderUi(
    <>
      <SourcePicker room={room} />
      <Grab />
    </>,
  );
  return { room, ...r };
}

beforeEach(() => window.localStorage.clear());

describe("playback issue toasts", () => {
  it("offers Pick another and Share converted stream to someone who can play it", () => {
    const { room } = mount({
      videoMeta: meta,
      roomMedia: "https://v.example.com/a.mkv",
      playback: { mode: "direct" },
      playbackIssue: { userId: "bob", name: "Bob", reason: "AC-3 audio" },
    } as any);
    const [message, opts] = toastMock.mock.calls[0];
    expect(message).toBe("Bob can't play this stream: AC-3 audio");
    expect(opts).toMatchObject({
      tone: "warning",
      id: "wp-issue-bob",
      duration: 10000,
    });
    expect(opts.actions.map((a: { label: string }) => a.label)).toEqual([
      "Pick another",
      "Share converted stream",
    ]);
    act(() => opts.actions[0].onClick());
    expect(screen.getByTestId("palette").textContent).toBe(
      `open:play:${JSON.stringify({ kind: "streams", videoMeta: meta })}`,
    );
    opts.actions[1].onClick();
    expect(room.share.startUrlShare).toHaveBeenCalledWith(
      "https://v.example.com/a.mkv",
      { startTime: 42, meta },
    );
  });

  it("says You for your own issue, without sharing", () => {
    mount({
      videoMeta: null,
      roomMedia: "https://v.example.com/a.mkv",
      playback: { mode: "fail", reason: "x" },
      playbackIssue: { userId: "me", name: "Me", reason: "HEVC" },
    } as any);
    const [message, opts] = toastMock.mock.calls[0];
    expect(message).toBe("You can't play this stream: HEVC");
    expect(opts.actions).toEqual([]);
    expect(opts.duration).toBe(6000);
  });

  it("doesn't offer sharing without WebCodecs or for non-direct links", () => {
    transcodeSupported.mockReturnValue(false);
    mount({
      videoMeta: null,
      roomMedia: "https://v.example.com/a.mkv",
      playback: { mode: "convert", heavy: false, reason: "" },
      playbackIssue: { userId: "bob", name: "Bob", reason: "r" },
    } as any);
    expect(toastMock.mock.calls[0][1].actions).toEqual([]);
    cleanup();
    toastMock.mockClear();
    transcodeSupported.mockReturnValue(true);
    mount({
      videoMeta: null,
      roomMedia: "https://www.youtube.com/watch?v=x",
      playback: { mode: "direct" },
      playbackIssue: { userId: "bob", name: "Bob", reason: "r" },
    } as any);
    expect(toastMock.mock.calls[0][1].actions).toEqual([]);
  });

  it("shows nothing without an issue, and the palette follows the room UI", () => {
    mount({});
    expect(toastMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("palette").textContent).toBe("closed");
    act(() => ui.openPicker({ mode: "queue" }));
    expect(screen.getByTestId("palette").textContent).toMatch(/^open:queue/);
  });
});

describe("usePickerActions", () => {
  it("stops the video for everyone, but not a share while its sharer is here", () => {
    const room = fakeRoom({ roomMedia: "https://v.example.com/a.mp4" });
    const { result } = renderHook(() => usePickerActions(room));
    expect(result.current.canStopVideo).toBe(true);
    result.current.stopVideo();
    expect(room.cmd.stopVideo).toHaveBeenCalled();
    const bob = { id: "bob", isScreenShare: true };
    const canStop = (roomMedia: string, participants: User[] = [bob]) =>
      renderHook(() => usePickerActions(fakeRoom({ roomMedia, participants })))
        .result.current.canStopVideo;
    expect(canStop("")).toBe(false);
    expect(canStop("screenshare://bob")).toBe(false);
    expect(canStop("fileshare://bob")).toBe(false);
    expect(canStop("screenshare://bob", [{ id: "me" }])).toBe(true);
    expect(canStop("fileshare://bob", [{ id: "me" }])).toBe(true);
  });

  it("queues a named link, stops sharing, and counts my own share as mine", () => {
    const room = fakeRoom({
      participants: [{ id: "me", isScreenShare: true }],
    });
    const { result } = renderHook(() => usePickerActions(room));
    expect(result.current.sharing).toBe("me");
    result.current.queueUrl("https://v.example.com/a.mp4", {
      name: "A",
      img: "https://img.example.com/a.jpg",
    });
    expect(room.playlist.addItem).toHaveBeenCalledWith({
      url: "https://v.example.com/a.mp4",
      name: "A",
      img: "https://img.example.com/a.jpg",
    });
    result.current.stopSharing();
    expect(room.share.stopPublishing).toHaveBeenCalled();
    result.current.playUrl("https://v.example.com/b.mp4", { name: "B" });
    expect(room.cmd.setMedia).toHaveBeenCalledWith(
      "https://v.example.com/b.mp4",
    );
    expect(
      renderHook(() => usePickerActions(fakeRoom())).result.current.sharing,
    ).toBe("none");
  });
});

describe("usePickerActions", () => {
  it("plays an AIOStreams stream with a readable name and sends its metadata", () => {
    const room = fakeRoom();
    const { result } = renderHook(() => usePickerActions(room));
    const episode = {
      id: "tt0000002:2:4",
      season: 2,
      episode: 4,
      title: "Four",
      released: null,
      thumbnail: null,
    };
    result.current.playStream(stream({ bingeGroup: "grp" }), {
      title: show,
      episode,
    });
    const url = (room.cmd.setMedia as any).mock.calls[0][0] as string;
    expect(url.startsWith(stream().url)).toBe(true);
    expect(getAttachedDisplayName(url)).toBe("Example Show · S02E04");
    expect(room.cmd.setVideoMeta).toHaveBeenCalledWith(
      url,
      expect.objectContaining({
        id: "tt0000002:2:4",
        season: 2,
        episode: 4,
        bingeGroup: "grp",
        title: "Example Show",
      }),
    );
    // Remembered as a title, not as the playback URL
    expect(loadRecents()[0]).toMatchObject({ kind: "title" });
    expect(window.localStorage.getItem("wp-recent-sources")).not.toContain(
      "aio.example.com",
    );
  });

  it("queues a stream with its name, poster and metadata", () => {
    const room = fakeRoom();
    const { result } = renderHook(() => usePickerActions(room));
    result.current.queueStream(stream(), { title: show });
    expect(room.playlist.addItem).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Example Show",
        img: show.poster,
        meta: expect.objectContaining({ id: show.id, type: "series" }),
      }),
    );
  });

  it("plays and queues plain links like the old toolbar", () => {
    const room = fakeRoom();
    const { result } = renderHook(() => usePickerActions(room));
    result.current.playUrl("https://v.example.com/a.mp4");
    expect(room.cmd.setMedia).toHaveBeenCalledWith(
      "https://v.example.com/a.mp4",
    );
    result.current.queueUrl("https://v.example.com/b.mp4");
    expect(room.playlist.add).toHaveBeenCalledWith(
      "https://v.example.com/b.mp4",
    );
    result.current.shareScreen();
    expect(room.store.set).toHaveBeenCalledWith({
      isScreenShareModalOpen: true,
    });
    result.current.shareFile();
    expect(room.store.set).toHaveBeenCalledWith({ isFileShareModalOpen: true });
  });

  it("saves titles and links for later, and takes a saved title off again", () => {
    const saved: WatchlistItem = {
      id: "w1",
      kind: "title",
      type: "series",
      catalogId: show.id,
      title: show.name,
      year: null,
      poster: null,
      addedAt: 1,
    };
    const room = fakeRoom({ watchlist: [] });
    Object.assign(room.cmd, { watchlist: vi.fn() });
    Object.assign(room.store, { get: () => ({ watchlist: [] }) });
    const { result } = renderHook(() => usePickerActions(room));
    const later = result.current.watchLater!;
    expect(later.isSaved(show.id)).toBe(false);
    later.toggle(show);
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "add",
      item: {
        type: "series",
        catalogId: show.id,
        title: show.name,
        year: show.year,
        poster: show.poster,
      },
    });
    later.addLink("https://v.example.com/a.mp4");
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "addLink",
      url: "https://v.example.com/a.mp4",
    });
    const on = fakeRoom({ watchlist: [saved] });
    Object.assign(on.cmd, { watchlist: vi.fn() });
    Object.assign(on.store, { get: () => ({ watchlist: [saved] }) });
    const r2 = renderHook(() => usePickerActions(on)).result.current;
    expect(r2.watchLater!.isSaved(show.id)).toBe(true);
    r2.watchLater!.toggle(show);
    expect(on.cmd.watchlist).toHaveBeenCalledWith({
      action: "remove",
      id: "w1",
    });
  });

  it("offers no Watch later to guests or ghosts (they have no list)", () => {
    const guest = renderHook(() => usePickerActions(fakeRoom()), {
      wrapper: ({ children }) => (
        <Providers role="guest" roomUi={false}>
          {children}
        </Providers>
      ),
    });
    expect(guest.result.current.watchLater).toBeUndefined();
    const ghost = renderHook(() => usePickerActions(fakeRoom({ ghost: true })));
    expect(ghost.result.current.watchLater).toBeUndefined();
    const member = renderHook(() => usePickerActions(fakeRoom()));
    expect(member.result.current.watchLater).toBeDefined();
  });

  it("reports who is sharing", () => {
    expect(
      renderHook(() => usePickerActions(fakeRoom({ isPublishing: true })))
        .result.current.sharing,
    ).toBe("me");
    expect(
      renderHook(() =>
        usePickerActions(
          fakeRoom({ participants: [{ id: "x", isScreenShare: true }] }),
        ),
      ).result.current.sharing,
    ).toBe("other");
  });
});

describe("display names", () => {
  it("round-trips a name through the URL fragment and shows it instead of the URL", () => {
    const url = withDisplayName(
      "https://aio.example.com/playback/x.mkv",
      "Show · S01E02 & more",
    );
    expect(url).toBe(
      "https://aio.example.com/playback/x.mkv#wp-name=Show%20%C2%B7%20S01E02%20%26%20more",
    );
    expect(
      getMediaDisplayName(url, {
        roomMedia: url,
        participants: [],
        nameMap: {},
      }),
    ).toBe("Show · S01E02 & more");
    const withHash = withDisplayName("https://v.example.com/a.mp4#t=10", "A");
    expect(withHash).toBe("https://v.example.com/a.mp4#t=10&wp-name=A");
    expect(getAttachedDisplayName(withHash)).toBe("A");
    expect(
      getAttachedDisplayName("https://v.example.com/a.mp4"),
    ).toBeUndefined();
  });
});

describe("getConvertStatus", () => {
  it("describes conversion progress", () => {
    expect(
      getConvertStatus({
        playback: { mode: "direct" },
        convertProgress: undefined,
      }),
    ).toBeNull();
    expect(
      getConvertStatus({
        playback: { mode: "convert", heavy: true, reason: "HEVC" },
        convertProgress: 0.342,
      }),
    ).toEqual({
      label: "Converting · 34% buffered",
      progress: 0.342,
      heavy: true,
      reason: "HEVC",
    });
  });
});
