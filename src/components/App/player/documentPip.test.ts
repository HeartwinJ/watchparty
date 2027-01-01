// Picture-in-picture helpers: feature detection, window size, copying styles into the PiP document, forwarding keys
// to the page, and moving the <video> out and back to exactly where it was.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ElementMover,
  copyDocumentStyles,
  cuesAlwaysNative,
  documentPipApi,
  forwardPlayerKeys,
  pipWindowSize,
  supportsVideoPip,
} from "./documentPip";

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("feature detection", () => {
  it("documentPipApi needs requestWindow", () => {
    expect(documentPipApi({} as Window)).toBeNull();
    expect(
      documentPipApi({ documentPictureInPicture: {} } as unknown as Window),
    ).toBeNull();
    const api = { requestWindow: vi.fn() };
    expect(
      documentPipApi({ documentPictureInPicture: api } as unknown as Window),
    ).toBe(api);
  });

  it("supportsVideoPip reads pictureInPictureEnabled", () => {
    expect(supportsVideoPip({} as Document)).toBe(false);
    expect(
      supportsVideoPip({ pictureInPictureEnabled: true } as Document),
    ).toBe(true);
  });

  it("cuesAlwaysNative only in Firefox", () => {
    expect(
      cuesAlwaysNative(
        "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
      ),
    ).toBe(true);
    expect(
      cuesAlwaysNative(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36",
      ),
    ).toBe(false);
    expect(
      cuesAlwaysNative(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      ),
    ).toBe(false);
    expect(typeof cuesAlwaysNative()).toBe("boolean");
  });
});

describe("pipWindowSize", () => {
  it("keeps the video's aspect ratio at 480 px wide", () => {
    expect(pipWindowSize(1920, 1080)).toEqual({ width: 480, height: 270 });
    expect(pipWindowSize(1920, 800)).toEqual({ width: 480, height: 200 });
    expect(pipWindowSize(640, 480)).toEqual({ width: 480, height: 360 });
  });

  it("16:9 until the size is known, and clamps extreme ratios", () => {
    expect(pipWindowSize(0, 0)).toEqual({ width: 480, height: 270 });
    expect(pipWindowSize(4000, 400)).toEqual({ width: 480, height: 160 });
    expect(pipWindowSize(400, 1000)).toEqual({ width: 480, height: 480 });
  });
});

describe("copyDocumentStyles", () => {
  it("copies stylesheets, <html> attributes and later stylesheets until stopped", async () => {
    document.documentElement.setAttribute("data-mantine-color-scheme", "dark");
    const style = document.createElement("style");
    style.textContent = ".a { color: red; }";
    document.head.append(style);
    const to = document.implementation.createHTMLDocument("pip");

    const stop = copyDocumentStyles(document, to);
    expect(to.documentElement.getAttribute("data-mantine-color-scheme")).toBe(
      "dark",
    );
    expect(to.head.querySelector("style")?.textContent).toContain(".a");

    // A lazily loaded chunk adds its styles later
    const late = document.createElement("style");
    late.textContent = ".late { color: blue; }";
    document.head.append(late);
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/assets/late.css";
    document.head.append(link);
    document.head.append(document.createElement("meta"));
    await new Promise((r) => setTimeout(r, 0));
    expect(to.head.textContent).toContain(".late");
    expect(to.head.querySelector("link")?.getAttribute("href")).toMatch(
      /\/assets\/late\.css$/,
    );

    stop();
    const after = document.createElement("style");
    after.textContent = ".after {}";
    document.head.append(after);
    await new Promise((r) => setTimeout(r, 0));
    expect(to.head.textContent).not.toContain(".after");
    document.documentElement.removeAttribute("data-mantine-color-scheme");
  });

  it("links stylesheets whose rules can't be read, skips unreadable ones without a URL", () => {
    const unreadable = (href: string | null) =>
      ({
        href,
        get cssRules(): CSSRuleList {
          throw new DOMException("cross-origin", "SecurityError");
        },
      }) as unknown as CSSStyleSheet;
    const from = {
      documentElement: document.createElement("html"),
      styleSheets: [
        unreadable("https://cdn.example.com/x.css"),
        unreadable(null),
      ],
      head: document.createElement("head"),
    } as unknown as Document;
    const to = document.implementation.createHTMLDocument("pip");
    copyDocumentStyles(from, to)();
    const links = to.head.querySelectorAll("link");
    expect(links).toHaveLength(1);
    expect(links[0].href).toBe("https://cdn.example.com/x.css");
  });

  it("works without MutationObserver", () => {
    vi.stubGlobal("MutationObserver", undefined);
    try {
      const to = document.implementation.createHTMLDocument("pip");
      expect(() => copyDocumentStyles(document, to)()).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("forwardPlayerKeys", () => {
  function setup() {
    const from = Object.assign(new EventTarget(), {
      document,
    }) as unknown as Window;
    const to = new EventTarget() as Window;
    const seen: string[] = [];
    const onKey = vi.fn((e: KeyboardEvent) => {
      seen.push(`${e.type}:${e.key}`);
      if (e.key === " " || e.key === "k") {
        e.preventDefault();
      }
    });
    to.addEventListener("keydown", onKey as unknown as EventListener);
    to.addEventListener("keyup", onKey as unknown as EventListener);
    const stop = forwardPlayerKeys(from, to);
    const press = (type: string, init: KeyboardEventInit) => {
      const e = new KeyboardEvent(type, { cancelable: true, ...init });
      from.dispatchEvent(e);
      return e;
    };
    return { press, seen, stop };
  }

  it("forwards the player's keys and the page's preventDefault", () => {
    const { press, seen } = setup();
    expect(press("keydown", { key: "k" }).defaultPrevented).toBe(true);
    expect(press("keydown", { key: "ArrowLeft" }).defaultPrevented).toBe(false);
    press("keydown", { key: "ArrowUp" });
    press("keydown", { key: "m" });
    press("keydown", { key: "v" });
    press("keydown", { key: "]" });
    press("keydown", { key: " " });
    expect(press("keyup", { key: " " }).defaultPrevented).toBe(true);
    expect(seen).toEqual([
      "keydown:k",
      "keydown:ArrowLeft",
      "keydown:ArrowUp",
      "keydown:m",
      "keydown:v",
      "keydown:]",
      "keydown: ",
      "keyup: ",
    ]);
  });

  it("keeps keys that make no sense in the window, chords, other keyups and typing", () => {
    const { press, seen, stop } = setup();
    press("keydown", { key: "f" });
    press("keydown", { key: "c" });
    press("keydown", { key: "?" });
    press("keydown", { key: "k", ctrlKey: true });
    press("keyup", { key: "k" });
    expect(seen).toEqual([]);
    stop();
    press("keydown", { key: "k" });
    expect(seen).toEqual([]);
  });

  it("not while typing in the window (the subtitle filter)", () => {
    const to = new EventTarget() as Window;
    const onKey = vi.fn();
    to.addEventListener("keydown", onKey);
    const stop = forwardPlayerKeys(window, to);
    const input = document.createElement("input");
    document.body.append(input);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", bubbles: true }),
    );
    expect(onKey).not.toHaveBeenCalled();
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", bubbles: true }),
    );
    expect(onKey).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("ElementMover", () => {
  it("moves the element and puts it back between the same siblings", () => {
    document.body.innerHTML =
      '<div id="p"><span></span><video id="v"></video><div id="cues"></div></div>';
    const parent = document.getElementById("p")!;
    const video = document.getElementById("v")!;
    const other = document.implementation.createHTMLDocument("pip");
    const slot = other.createElement("div");
    slot.append(other.createElement("span"));
    other.body.append(slot);

    const mover = new ElementMover(video);
    expect(mover.moved).toBe(false);
    mover.moveTo(slot);
    expect(mover.moved).toBe(true);
    expect(slot.firstChild).toBe(video);
    expect(video.ownerDocument).toBe(other);
    // React removes the cue overlay meanwhile and adds it back later
    document.getElementById("cues")!.remove();
    parent.append(Object.assign(document.createElement("div"), { id: "x" }));
    // Moving again (a re-render) keeps the one placeholder
    mover.moveTo(slot);

    mover.restore();
    expect(mover.moved).toBe(false);
    expect(video.ownerDocument).toBe(document);
    expect(Array.from(parent.childNodes, (n) => n.nodeName)).toEqual([
      "SPAN",
      "VIDEO",
      "DIV",
    ]);
    // Restoring twice is harmless
    mover.restore();
    expect(video.parentNode).toBe(parent);
  });

  it("does nothing for an element without a parent; restores nowhere once its place is gone", () => {
    const loose = document.createElement("video");
    const slot = document.createElement("div");
    const mover = new ElementMover(loose);
    mover.moveTo(slot);
    expect(mover.moved).toBe(false);
    expect(slot.childNodes).toHaveLength(0);

    document.body.innerHTML = '<div id="p"><video id="v"></video></div>';
    const video = document.getElementById("v")!;
    const m2 = new ElementMover(video);
    m2.moveTo(slot);
    document.getElementById("p")!.innerHTML = "";
    m2.restore();
    expect(m2.moved).toBe(false);
    expect(video.parentNode).toBe(slot);
  });
});
