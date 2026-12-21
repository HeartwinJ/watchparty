import { beforeEach, describe, expect, it, vi } from "vitest";

const toastMock = vi.fn();
vi.mock("../ui/toast", () => ({ toast: (...a: unknown[]) => toastMock(...a) }));
const apiFetch = vi.fn<(path: string) => Promise<Response>>();
vi.mock("../../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/api")>()),
  apiFetch: (path: string) => apiFetch(path),
}));

const { canDownloadVideo, downloadRoomVideo } = await import("./download");

const meta: VideoMeta = {
  source: "aiostreams",
  type: "movie",
  id: "tt1",
  imdbId: "tt1",
  season: null,
  episode: null,
  title: "Big Movie",
  episodeTitle: null,
  poster: null,
  bingeGroup: null,
};
const host = { isHost: true, canControl: true };
const media = "https://aio.example.com/playback/BLOB/a.mkv#wp-name=Big%20Movie";

beforeEach(() => {
  toastMock.mockClear();
  apiFetch.mockReset();
});

describe("canDownloadVideo", () => {
  it("only for room controllers (not ghosts) with an AIOStreams stream on", () => {
    const base = {
      roomHost: host,
      ghost: false,
      roomMedia: media,
      videoMeta: meta,
    };
    expect(canDownloadVideo(base)).toBe(true);
    expect(
      canDownloadVideo({
        ...base,
        roomHost: { isHost: false, canControl: false },
      }),
    ).toBe(false);
    expect(canDownloadVideo({ ...base, roomHost: null })).toBe(false);
    expect(canDownloadVideo({ ...base, ghost: true })).toBe(false);
    expect(canDownloadVideo({ ...base, videoMeta: null })).toBe(false);
    expect(canDownloadVideo({ ...base, roomMedia: "" })).toBe(false);
    expect(canDownloadVideo({ ...base, roomMedia: "screenshare://a" })).toBe(
      false,
    );
  });
});

describe("downloadRoomVideo", () => {
  it("asks first, then opens our own route (never the stream URL)", async () => {
    apiFetch.mockResolvedValue(Response.json({ ok: true }));
    const open = vi.fn();
    expect(await downloadRoomVideo("brave otter", open)).toBe(true);
    expect(apiFetch).toHaveBeenCalledWith(
      "/rooms/brave%20otter/download?check=1",
    );
    expect(open).toHaveBeenCalledTimes(1);
    const href = open.mock.calls[0][0] as string;
    expect(href).toMatch(/\/rooms\/brave%20otter\/download$/);
    expect(href).not.toContain("aio.example.com");
    expect(toastMock).toHaveBeenCalledWith("Your download is starting.", {
      id: "download-video",
    });
  });

  it("shows why when the server refuses", async () => {
    const open = vi.fn();
    apiFetch.mockResolvedValue(
      Response.json({ error: "not_downloadable" }, { status: 409 }),
    );
    expect(await downloadRoomVideo("r", open)).toBe(false);
    expect(toastMock).toHaveBeenLastCalledWith(
      "Only Movies & Shows streams can be downloaded.",
      expect.objectContaining({ tone: "danger" }),
    );
    apiFetch.mockResolvedValue(
      Response.json({ error: "forbidden" }, { status: 403 }),
    );
    await downloadRoomVideo("r", open);
    expect(toastMock).toHaveBeenLastCalledWith(
      "Only the room's host can download the video.",
      expect.objectContaining({ tone: "danger" }),
    );
    apiFetch.mockResolvedValue(new Response("oops", { status: 500 }));
    await downloadRoomVideo("r", open);
    expect(toastMock).toHaveBeenLastCalledWith(
      "Couldn't download the video.",
      expect.objectContaining({ tone: "danger" }),
    );
    apiFetch.mockRejectedValue(new TypeError("offline"));
    await downloadRoomVideo("r", open);
    expect(toastMock).toHaveBeenLastCalledWith(
      "Couldn't reach the server to download the video.",
      expect.objectContaining({ tone: "danger" }),
    );
    expect(open).not.toHaveBeenCalled();
  });

  it("uses a hidden download link by default", async () => {
    apiFetch.mockResolvedValue(Response.json({ ok: true }));
    const clicked: HTMLAnchorElement[] = [];
    const spy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this);
      });
    await downloadRoomVideo("r");
    expect(clicked).toHaveLength(1);
    expect(clicked[0].getAttribute("download")).toBe("");
    expect(clicked[0].href).toMatch(/\/rooms\/r\/download$/);
    // Removed again
    expect(document.body.contains(clicked[0])).toBe(false);
    spy.mockRestore();
  });
});
