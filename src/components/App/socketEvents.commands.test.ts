// The typed socket commands: what each one sends.
import { describe, expect, it } from "vitest";
import { createRoomCommands } from "./socketEvents";
import { FakeSocket } from "../../test/fakeSocket";

describe("createRoomCommands", () => {
  it("is a no-op before the socket exists", () => {
    const cmd = createRoomCommands(() => undefined);
    expect(() => cmd.play()).not.toThrow();
  });

  it("emits every command with its typed payload", () => {
    const socket = new FakeSocket();
    socket.receive("connect");
    const cmd = createRoomCommands(() => socket as any);
    const meta = { source: "aiostreams" } as any;
    cmd.setName("Sam");
    cmd.setMedia("https://x/a.mp4");
    cmd.stopVideo();
    cmd.play();
    cmd.pause();
    cmd.seek(5);
    cmd.setPlaybackRate(1.5);
    cmd.setPlaybackRate(2, { hold: true });
    cmd.setLoop(true);
    cmd.reportTime(3);
    cmd.reportDuration(100);
    cmd.sendChat("hi");
    cmd.sendChatV2({ msg: "hi" } as any);
    cmd.addReaction({ value: "👍", msgId: "a", msgTimestamp: "1" });
    cmd.removeReaction({ value: "👍", msgId: "a", msgTimestamp: "1" });
    cmd.joinScreenShare(true);
    cmd.leaveScreenShare();
    cmd.setSubtitle("/subtitle/x");
    cmd.setSubtitleOffset(1.5);
    cmd.setSubtitleTiming({ offset: 1, scale: 1.04 });
    cmd.subtitleSync({ action: "failed" } as any);
    cmd.askHost();
    cmd.playlistNext("https://x/a.mp4");
    cmd.playlistAdd("https://x/b.mp4");
    cmd.playlistAddItem({ url: "https://x/c.mp4", name: "C" });
    cmd.playlistPlay(0, "https://x/b.mp4");
    cmd.playlistMove(0, 2, "https://x/b.mp4");
    cmd.playlistDelete(1, "https://x/c.mp4");
    cmd.setVideoMeta("https://x/a.mp4", meta);
    cmd.reportPlaybackIssue("no audio");
    cmd.setRoomSettings({ title: "Movie night" });
    cmd.setRoomPassword({ action: "regenerate" });
    cmd.kickUser("bob");
    cmd.deleteRoom();
    cmd.reportReadyState({ ready: true });
    cmd.skipReadyCheck();
    cmd.nextEpisode({ action: "cancel" });
    cmd.signal("bob", { ice: {} as any }, true);
    cmd.call({ action: "join" } as any);
    cmd.callSignal("bob", "s1", { description: {} } as any);
    cmd.moderateCall("bob", "mute" as any);
    expect(socket.emitted).toEqual([
      ["CMD:name", "Sam"],
      ["CMD:host", "https://x/a.mp4"],
      ["CMD:host", ""],
      ["CMD:play"],
      ["CMD:pause"],
      ["CMD:seek", 5],
      ["CMD:playbackRate", 1.5],
      ["CMD:playbackRate", 2, { hold: true }],
      ["CMD:loop", true],
      ["CMD:ts", 3],
      ["CMD:duration", 100],
      ["CMD:chat", "hi"],
      ["CMD:chatV2", { msg: "hi" }],
      ["CMD:addReaction", { value: "👍", msgId: "a", msgTimestamp: "1" }],
      ["CMD:removeReaction", { value: "👍", msgId: "a", msgTimestamp: "1" }],
      ["CMD:joinScreenShare", { file: true }],
      ["CMD:leaveScreenShare"],
      ["CMD:subtitle", "/subtitle/x"],
      ["CMD:subtitleOffset", 1.5],
      ["CMD:subtitleTiming", { offset: 1, scale: 1.04 }],
      ["CMD:subtitleSync", { action: "failed" }],
      ["CMD:askHost"],
      ["CMD:playlistNext", "https://x/a.mp4"],
      ["CMD:playlistAdd", "https://x/b.mp4"],
      ["CMD:playlistAdd", { url: "https://x/c.mp4", name: "C" }],
      ["CMD:playlistPlay", { index: 0, url: "https://x/b.mp4" }],
      ["CMD:playlistMove", { index: 0, toIndex: 2, url: "https://x/b.mp4" }],
      ["CMD:playlistDelete", { index: 1, url: "https://x/c.mp4" }],
      ["CMD:videoMeta", { url: "https://x/a.mp4", meta }],
      ["CMD:playbackIssue", { reason: "no audio" }],
      ["CMD:roomSettings", { title: "Movie night" }],
      ["CMD:roomPassword", { action: "regenerate" }],
      ["CMD:kickUser", { userToBeKicked: "bob" }],
      ["CMD:deleteRoom"],
      ["CMD:readyState", { ready: true }],
      ["CMD:readyCheckSkip"],
      ["CMD:nextEpisode", { action: "cancel" }],
      ["signalSS", { to: "bob", msg: { ice: {} }, sharer: true }],
      ["CMD:call", { action: "join" }],
      ["CMD:callSignal", { to: "bob", toSession: "s1", description: {} }],
      ["CMD:callModerate", { action: "mute", clientId: "bob" }],
    ]);
  });
});
