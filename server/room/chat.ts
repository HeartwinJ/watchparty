// People and chat: names, pictures, chat messages (with replies), reactions, and deleting messages (room controls).
import type { Socket } from "socket.io";
import type { Room } from "../room.ts";
import type { SocketHandlers } from "./types.ts";

/** Connections whose page sent its name: it does so by itself when it connects, later ones are someone's doing */
const named = new WeakSet<Socket>();

export function registerChatHandlers(
  room: Room,
  { socket, on, hostOnly }: SocketHandlers,
) {
  on("CMD:name", (data: unknown) => changeUserName(room, socket, data));
  on("CMD:picture", (data: unknown) => changeUserPicture(room, socket, data));
  on("CMD:chat", (data: unknown) => {
    if (typeof data === "string") {
      sendChatMessage(room, socket, data);
    }
  });
  on("CMD:chatV2", (data: unknown) => sendChatMessage(room, socket, data));
  on("CMD:addReaction", (data: unknown) => addReaction(room, socket, data));
  on("CMD:removeReaction", (data: unknown) => {
    removeReaction(room, socket, data);
  });
  on(
    "CMD:deleteChatMessages",
    hostOnly((data) => deleteChatMessages(room, data)),
  );
}

function changeUserName(room: Room, socket: Socket, data: unknown) {
  if (typeof data !== "string" || !data || data.length > 50) {
    return;
  }
  if (named.has(socket) && !room.floodLimits.allow("name", socket)) {
    return;
  }
  named.add(socket);
  room.nameMap[socket.clientId] = data;
  room.usage.rename(socket.id, data);
  room.io.of(room.roomId).emit("REC:nameMap", room.nameMap);
}

function changeUserPicture(room: Room, socket: Socket, data: unknown) {
  if (typeof data !== "string" || data.length > 10000) {
    return;
  }
  room.pictureMap[socket.clientId] = data;
  room.io.of(room.roomId).emit("REC:pictureMap", room.pictureMap);
}

const isValidChatMessage = (msg: string | undefined) =>
  Boolean(msg && msg.length <= 10000);

function sendChatMessage(room: Room, socket: Socket, raw: unknown) {
  // Support legacy string and V2 object chat payloads.
  const payload = typeof raw === "string" ? { msg: raw } : raw;
  if (!payload || typeof payload !== "object") {
    return;
  }

  // Validate supported fields.
  const data = payload as Record<string, unknown>;
  const msg = typeof data.msg === "string" ? data.msg : undefined;
  const replyToId =
    typeof data.replyToId === "string" ? data.replyToId : undefined;
  const replyToTimestamp =
    typeof data.replyToTimestamp === "string"
      ? data.replyToTimestamp
      : undefined;

  if (!msg || !isValidChatMessage(msg)) {
    return;
  }

  // Require both reply fields or neither.
  if (Boolean(replyToId) !== Boolean(replyToTimestamp)) {
    return;
  }

  if (!room.floodLimits.allow("chat", socket)) {
    return;
  }

  const baseMsg: ChatMessageBase = { id: socket.clientId, msg };
  const emitChatMessage = (chatMsg: ChatMessageBase) => {
    room.addChatMessage(socket, chatMsg);
  };

  // No reply metadata -> regular message.
  if (!replyToId || !replyToTimestamp) {
    emitChatMessage(baseMsg);
    return;
  }

  const target = room.chat.find(
    (m) => m.id === replyToId && m.timestamp === replyToTimestamp,
  );
  // Missing target -> fall back to regular message.
  if (!target) {
    emitChatMessage(baseMsg);
    return;
  }

  emitChatMessage({
    ...baseMsg,
    replyToId,
    replyToTimestamp,
    replyToUserId: replyToId,
    replyToMsg: target.msg || "",
  });
}

/** Different emoji on one message */
const REACTIONS_MAX = 20;

/** Only the known fields, as strings: the result is saved with the message and sent to everyone */
function parseReaction(raw: unknown): Omit<Reaction, "user"> | null {
  const { value, msgId, msgTimestamp } = (raw ?? {}) as Record<string, unknown>;
  if (
    typeof value !== "string" ||
    typeof msgId !== "string" ||
    typeof msgTimestamp !== "string" ||
    !value ||
    // Emojis can be multiple bytes
    value.length > 8 ||
    // "toString" and the like aren't free keys of msg.reactions
    value in {}
  ) {
    return null;
  }
  return { value, msgId, msgTimestamp };
}

function addReaction(room: Room, socket: Socket, raw: unknown) {
  const data = parseReaction(raw);
  if (!data) {
    return;
  }
  const msg = room.chat.find(
    (m) => m.id === data.msgId && m.timestamp === data.msgTimestamp,
  );
  if (!msg) {
    return;
  }
  msg.reactions = msg.reactions || {};
  if (
    !msg.reactions[data.value] &&
    Object.keys(msg.reactions).length >= REACTIONS_MAX
  ) {
    return;
  }
  msg.reactions[data.value] = msg.reactions[data.value] || [];

  if (!msg.reactions[data.value].includes(socket.clientId)) {
    msg.reactions[data.value].push(socket.clientId);
    const reaction: Reaction = { user: socket.clientId, ...data };
    room.io.of(room.roomId).emit("REC:addReaction", reaction);
  }
}

function removeReaction(room: Room, socket: Socket, raw: unknown) {
  const data = parseReaction(raw);
  if (!data) {
    return;
  }
  const msg = room.chat.find(
    (m) => m.id === data.msgId && m.timestamp === data.msgTimestamp,
  );
  if (!msg || !msg.reactions?.[data.value]) {
    return;
  }
  msg.reactions[data.value] = msg.reactions[data.value].filter(
    (id) => id !== socket.clientId,
  );
  if (!msg.reactions[data.value].length) {
    // So it doesn't count towards REACTIONS_MAX
    delete msg.reactions[data.value];
  }
  const reaction: Reaction = { user: socket.clientId, ...data };
  room.io.of(room.roomId).emit("REC:removeReaction", reaction);
}

/**
 * CMD:deleteChatMessages: `{}` is every message, `{author}` a person's and `{author, timestamp}` one. Anything else is
 * null, so a malformed command never counts as "every message".
 */
function parseDeleteMessages(
  raw: unknown,
): { author?: string; timestamp?: string } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const { author, timestamp, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length) {
    return null;
  }
  if (author === undefined && timestamp === undefined) {
    return {};
  }
  // Lines without a person have the author ""
  if (typeof author !== "string" || (!author && !timestamp)) {
    return null;
  }
  if (timestamp === undefined) {
    return { author };
  }
  return typeof timestamp === "string" && timestamp
    ? { author, timestamp }
    : null;
}

function deleteChatMessages(room: Room, raw: unknown) {
  const data = parseDeleteMessages(raw);
  if (!data) {
    return;
  }
  if (data.author === undefined) {
    room.chat.length = 0;
  } else {
    room.chat = room.chat.filter((msg) => {
      if (data.timestamp) {
        return msg.id !== data.author || msg.timestamp !== data.timestamp;
      }
      return msg.id !== data.author;
    });
    // Replies quote the message they answer
    for (const msg of room.chat) {
      if (
        msg.replyToMsg &&
        msg.replyToId === data.author &&
        (!data.timestamp || msg.replyToTimestamp === data.timestamp)
      ) {
        msg.replyToMsg = "";
      }
    }
  }
  room.io.of(room.roomId).emit("chatinit", room.chat);
  room.saveRoom();
}
