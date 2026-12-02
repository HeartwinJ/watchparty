import { describe, expect, it } from "vitest";
import { showMeeting } from "./meeting";

const member = (clientId: string) => ({
  clientId,
  session: `${clientId}session`,
  muted: false,
  camera: false,
  wantsVideo: true,
  joinedAt: 1,
  reconnecting: false,
});

describe("showMeeting", () => {
  const empty = { roomMedia: "", ghost: false, call: { members: [] } };
  const oneInCall = { ...empty, call: { members: [member("a")] } };

  it("only with nothing playing and someone in the call (one person is enough)", () => {
    expect(showMeeting(empty)).toBe(false);
    expect(showMeeting(oneInCall)).toBe(true);
    expect(
      showMeeting({ ...empty, call: { members: [member("a"), member("b")] } }),
    ).toBe(true);
  });

  it("any media (a video, a screen or file share) brings the normal player back", () => {
    for (const media of [
      "https://example.com/a.mp4",
      "screenshare://abc",
      "fileshare://abc",
    ]) {
      expect(showMeeting({ ...oneInCall, roomMedia: media })).toBe(false);
    }
  });

  it("never for a ghost", () => {
    expect(showMeeting({ ...oneInCall, ghost: true })).toBe(false);
  });
});
