// The server's HTTP side for client tests: the real apiFetch, auth, rooms… modules run, and `fetch` answers from
// `routes`. A request without a route fails the test (setup.ts).
import { vi } from "vitest";
import { serverPath } from "../utils/api";
import { refuseRequest } from "./setup";

export interface FakeRequest {
  /** "POST /rooms/:id/join" as it was called: "POST /rooms/brave-otter/join" */
  route: string;
  url: URL;
  /** The JSON body (or the raw one when it isn't JSON) */
  body: any;
  init: RequestInit | undefined;
  /** The values of the route's `:params` */
  params: Record<string, string>;
}
/** A Response as is, anything else as 200 JSON; a function may throw to have the request fail like a dead network */
export type Handler =
  | Response
  | Record<string, unknown>
  | readonly unknown[]
  | ((req: FakeRequest) => unknown);

export const status = (code: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), {
    status: code,
    headers: { "Content-Type": "application/json" },
  });
/** What fetch() does without a connection */
export const offline = () => {
  throw new TypeError("Failed to fetch");
};

function matches(route: string, method: string, url: URL) {
  const [m, path] = route.split(" ");
  const own = url.origin === new URL(serverPath).origin;
  const want = path.startsWith("http") ? new URL(path) : null;
  if (m !== method || (want ? want.origin !== url.origin : !own)) {
    return null;
  }
  const a = (want?.pathname ?? path).split("/");
  const b = url.pathname.split("/");
  if (a.at(-1) === "*" ? b.length < a.length : b.length !== a.length) {
    return null;
  }
  const params: Record<string, string> = {};
  const ok = a.every((part, i) => {
    if (part === "*") {
      return true;
    }
    if (part.startsWith(":")) {
      params[part.slice(1)] = decodeURIComponent(b[i]);
      return true;
    }
    return part === b[i];
  });
  return ok ? params : null;
}

/** `routes`: "GET /rooms/mine", "POST /rooms/:id/join", "GET /addon/*" (own server) or with a full URL */
export function installHttp(routes: Record<string, Handler> = {}) {
  const table = new Map(Object.entries(routes));
  const requests: FakeRequest[] = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input), window.location.href);
    const method = init?.method ?? "GET";
    for (const [route, handler] of table) {
      const params = matches(route, method, url);
      if (!params) {
        continue;
      }
      let body: any = init?.body;
      try {
        body = typeof body === "string" ? JSON.parse(body) : body;
      } catch {
        // Not JSON: as it is
      }
      const req = {
        route: `${method} ${url.pathname}`,
        url,
        body,
        init,
        params,
      };
      requests.push(req);
      const answer =
        typeof handler === "function" ? await handler(req) : handler;
      if (init?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      return answer instanceof Response ? answer.clone() : status(200, answer);
    }
    throw refuseRequest(`${method} ${url.href}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    requests,
    /** Adds or replaces an answer */
    on(route: string, handler: Handler) {
      table.set(route, handler);
    },
    /** The requests to e.g. "POST /login" */
    to: (route: string) => requests.filter((r) => r.route === route),
  };
}
export type FakeHttp = ReturnType<typeof installHttp>;
