// Shared harness for server scenario tests: the real app (createApp) on a random port, with people who really log in,
// accept an invite or join with the room password. Nothing in socket.data is set by hand.
//
// - Every person keeps a log of what their socket received (`got`, `last`, `clear`), so tests can check what
//   everyone else saw, not only the sender.
// - `app.settle()` waits for a round trip with every socket, so a test never needs a fixed sleep.
// - `startApp({ clock: true })` fakes Date and timers; `app.advance(ms)` runs them. Sockets and HTTP stay real.
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { vi } from "vitest";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import defaultConfig from "../config.ts";
import { createApp, type AppConfig } from "../app.ts";
import { Room } from "../room.ts";
import { openDatabase } from "../utils/db.ts";
import { setYoutubeClient } from "../utils/youtube.ts";

export const OWNER_PASSWORD = "owner-password";
export const MEMBER_PASSWORD = "member-password";

/** Every integration off, whatever the developer's own .env says */
const TEST_CONFIG: AppConfig = {
  ...defaultConfig,
  NODE_ENV: "test",
  SSL_KEY_FILE: "",
  SSL_CRT_FILE: "",
  DATA_DIR: "/nonexistent-test-data",
  APP_PASSWORD: "",
  ADMIN_USERNAME: "admin",
  ADMIN_PASSWORD: OWNER_PASSWORD,
  MAX_ROOMS_PER_USER: 3,
  SESSION_SECRET: "harness-secret",
  TRUST_PROXY: "loopback",
  CF_TURN_KEY_ID: "",
  CF_TURN_API_TOKEN: "",
  YOUTUBE_API_KEY: "",
  OPENSUBTITLES_KEY: "",
  AIOSTREAMS_MANIFEST_URL: "",
  GHOST_SPECTATE: false,
  CINEMETA_URL: "http://127.0.0.1:9",
  KITSU_URL: "http://127.0.0.1:9",
  SPONSORBLOCK_URL: "off",
  INTRODB_URL: "off",
  THEINTRODB_URL: "off",
  ANISKIP_URL: "off",
};

const realFetch = globalThis.fetch;
const realSetImmediate = globalThis.setImmediate;
/** Lets real socket traffic through (setImmediate is never faked) */
const turn = () => new Promise<void>((r) => realSetImmediate(r));

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
  json: any;
}

/** One browser: its cookies and its requests */
export class Browser {
  readonly cookies = new Map<string, string>();
  private app: TestApp;
  /** The address the server sees (X-Forwarded-For from a trusted proxy), for per-IP limits */
  ip: string | undefined;

  constructor(app: TestApp, ip?: string) {
    this.app = app;
    this.ip = ip;
  }

  get cookie() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async request(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    const resp = await realFetch(this.app.base + path, {
      method,
      redirect: "manual",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(this.cookies.size ? { Cookie: this.cookie } : {}),
        ...(this.ip ? { "X-Forwarded-For": this.ip } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of resp.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (!value || /expires=Thu, 01 Jan 1970/i.test(line)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
    const text = await resp.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: resp.status, headers: resp.headers, text, json };
  }

  get = (path: string) => this.request("GET", path);
  post = (path: string, body: unknown = {}) => this.request("POST", path, body);
  patch = (path: string, body: unknown = {}) =>
    this.request("PATCH", path, body);
  delete = (path: string) => this.request("DELETE", path);
}

export interface ReceivedEvent {
  event: string;
  args: any[];
}

/** Someone connected to a room, with everything their socket received since connecting (or since `clear`) */
export class Person {
  readonly socket: ClientSocket;
  readonly clientId: string;
  readonly sessionId: string;
  readonly browser: Browser;
  log: ReceivedEvent[] = [];

  constructor(
    socket: ClientSocket,
    ids: { clientId: string; sessionId: string },
    browser: Browser,
  ) {
    this.socket = socket;
    this.clientId = ids.clientId;
    this.sessionId = ids.sessionId;
    this.browser = browser;
    socket.onAny((event: string, ...args: any[]) => {
      this.log.push({ event, args });
    });
  }

  emit(event: string, ...args: unknown[]) {
    this.socket.emit(event, ...args);
  }

  /** The first argument of every `event` received, oldest first */
  got<T = any>(event: string): T[] {
    return this.log.filter((e) => e.event === event).map((e) => e.args[0]);
  }

  last<T = any>(event: string): T | undefined {
    return this.got<T>(event).at(-1);
  }

  clear() {
    this.log = [];
  }
}

export class TestApp {
  readonly ctx: ReturnType<typeof createApp>;
  readonly people: Person[] = [];
  readonly fakeClock: boolean;
  base = "";

  constructor(config: Partial<AppConfig>, fakeClock: boolean) {
    this.fakeClock = fakeClock;
    this.ctx = createApp({
      config: { ...TEST_CONFIG, ...config },
      db: openDatabase(":memory:"),
    });
    if (fakeClock) {
      // Clients hang up once the clock passes their ping deadline, so moving it on by hours would drop everyone
      Object.assign(this.ctx.io.engine.opts, {
        pingInterval: 7 * 24 * 3600_000,
        pingTimeout: 7 * 24 * 3600_000,
      });
    }
  }

  get db() {
    return this.ctx.db;
  }

  browser(ip?: string) {
    return new Browser(this, ip);
  }

  /** The platform owner, signed in through POST /login */
  async owner() {
    const browser = this.browser();
    await ok(
      browser.post("/login", { username: "admin", password: OWNER_PASSWORD }),
    );
    return browser;
  }

  /** A member who accepted an invite the owner made */
  async member(username: string) {
    const owner = await this.owner();
    const invite = await ok(owner.post("/admin/invites"));
    const browser = this.browser();
    const accepted = await ok(
      browser.post(`/invites/${invite.json.token}/accept`, {
        username,
        password: MEMBER_PASSWORD,
      }),
    );
    return Object.assign(browser, { userId: accepted.json.user.id as string });
  }

  /** Another device of a member */
  async signIn(username: string, password = MEMBER_PASSWORD) {
    const browser = this.browser();
    await ok(browser.post("/login", { username, password }));
    return browser;
  }

  /** An anonymous guest who typed the room's password */
  async guest(roomId: string) {
    const browser = this.browser();
    const { access } = this.room(roomId);
    await ok(
      browser.post(`/rooms${roomId}/join`, { password: access.password }),
    );
    return browser;
  }

  /** Creates a room through POST /createRoom; returns its id ("/name") */
  async createRoom(browser: Browser, body: unknown = {}): Promise<string> {
    return (await ok(browser.post("/createRoom", body))).json.name;
  }

  room(roomId: string): Room {
    const room = this.ctx.loadRoom(roomId);
    if (!room) {
      throw new Error(`no such room: ${roomId}`);
    }
    return room;
  }

  /** The room as it's stored in the database right now: what would survive a restart */
  saved(roomId: string): any {
    const row = this.db
      .prepare("SELECT data FROM rooms WHERE roomId = ?")
      .get(roomId) as { data: string } | undefined;
    return row && JSON.parse(row.data);
  }

  /**
   * Opens the room page's socket. Rejects with the server's connect_error when refused. Pass an earlier person's
   * `clientId`/`sessionId` to come back as them.
   */
  async connect(
    browser: Browser,
    roomId: string,
    opts: {
      clientId?: string;
      sessionId?: string;
      query?: Record<string, string>;
    } = {},
  ): Promise<Person> {
    const clientId = opts.clientId ?? randomUUID();
    const sessionId = opts.sessionId ?? randomUUID() + randomUUID();
    const socket = connect(this.base + roomId, {
      transports: ["websocket"],
      query: { ...opts.query, clientId },
      auth: { sessionId },
      extraHeaders: browser.cookies.size ? { cookie: browser.cookie } : {},
      forceNew: true,
      reconnection: false,
      autoConnect: false,
    });
    // Logs from before the connection, so the snapshots a joiner gets are never missed
    const person = new Person(socket, { clientId, sessionId }, browser);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("connect_error", reject);
        socket.connect();
      });
    } catch (e) {
      socket.disconnect();
      throw e;
    }
    this.people.push(person);
    await this.settle();
    return person;
  }

  /** Disconnects someone and waits until the server noticed */
  async leave(person: Person) {
    const server = this.serverSocket(person);
    const gone = server
      ? new Promise<void>((r) => server.once("disconnect", () => r()))
      : undefined;
    person.socket.disconnect();
    await gone;
    await this.settle();
  }

  private serverSocket(person: Person) {
    const { id } = person.socket;
    for (const nsp of this.ctx.io._nsps.values()) {
      const socket = id ? nsp.sockets.get(id) : undefined;
      if (socket) {
        return socket;
      }
    }
    return undefined;
  }

  /** One round trip: the server handled everything this person sent, and they received everything sent before */
  private async roundTrip(person: Person) {
    const server = this.serverSocket(person);
    if (!server || !person.socket.connected) {
      return;
    }
    await new Promise<void>((resolve) => {
      // Dropped meanwhile (kicked, room deleted): nothing more will arrive
      person.socket.once("disconnect", () => resolve());
      server.once("test:barrier", (ack: () => void) => ack());
      person.socket.emit("test:barrier", resolve);
    });
  }

  /** Waits until the server handled everything sent so far and everyone received the result */
  async settle() {
    // First everyone's commands reach the server, then everything they caused reaches everyone
    for (let i = 0; i < 2; i++) {
      await Promise.all(this.people.map((p) => this.roundTrip(p)));
      await turn();
    }
  }

  /** Moves the fake clock on, a second at a time like the room's own timer */
  async advance(ms: number) {
    if (!this.fakeClock) {
      throw new Error("startApp({ clock: true }) first");
    }
    for (let left = ms; left > 0; left -= 1000) {
      await vi.advanceTimersByTimeAsync(Math.min(1000, left));
      await turn();
    }
    await this.settle();
  }

  /** Skips ahead: the clock moves, but timers only run once, as after a laptop's sleep. For waits of hours. */
  async jump(ms: number) {
    vi.setSystemTime(Date.now() + ms);
    await this.advance(1000);
  }

  async close() {
    for (const person of this.people) {
      person.socket.disconnect();
    }
    for (const room of [...this.ctx.rooms.values()]) {
      room.destroy();
    }
    this.ctx.server.closeAllConnections();
    await new Promise<void>((r) => this.ctx.io.close(() => r()));
    try {
      this.ctx.db.close();
    } catch {
      // Closed by the test (saveAndClose)
    }
    // What createApp() set on the class
    Room.onDeleted = null;
    Room.onAccountJoin = null;
    Room.ghostSpectate = false;
    Room.hostPolicy = null;
    Room.nextEpisodeResolver = null;
    Room.episodeResolver = null;
    Room.isAioStream = null;
    Room.pickServices = null;
    Room.sponsorBlock = null;
    Room.episodeSegments = null;
  }
}

async function ok(reply: Promise<Reply>) {
  const r = await reply;
  if (r.status < 200 || r.status > 299) {
    throw new Error(`expected success, got ${r.status}: ${r.text}`);
  }
  return r;
}

let running: TestApp[] = [];

/** Starts the app. `config` overrides settings (every integration is off); `ADMIN_PASSWORD: ""` is open mode. */
export async function startApp(
  opts: { config?: Partial<AppConfig>; clock?: boolean } = {},
): Promise<TestApp> {
  if (opts.clock) {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
      ],
    });
  }
  // Never YouTube itself (a key in the developer's .env would be used). Tests can set their own after startApp.
  setYoutubeClient({
    apiKey: "",
    fetchFn: () => Promise.reject(new Error("no network in tests")),
  });
  const app = new TestApp(opts.config ?? {}, Boolean(opts.clock));
  running.push(app);
  await new Promise<void>((r) => app.ctx.server.listen(0, "127.0.0.1", r));
  const { port } = app.ctx.server.address() as AddressInfo;
  app.base = `http://127.0.0.1:${port}`;
  return app;
}

/** Call from afterEach: closes every app and puts the real clock back */
export async function stopApps() {
  const apps = running;
  running = [];
  for (const app of apps) {
    await app.close();
  }
  vi.useRealTimers();
}
