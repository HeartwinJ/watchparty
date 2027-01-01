// Room keyboard shortcuts.

export type ShortcutAction =
  | { type: "togglePlay" }
  | { type: "seekBy"; seconds: number }
  | { type: "volumeBy"; delta: number }
  | { type: "toggleMute" }
  | { type: "toggleCamera" }
  | { type: "toggleFullscreen" }
  | { type: "chat" }
  | { type: "chatPanel" }
  | { type: "subtitleOffsetBy"; delta: number }
  | { type: "showShortcuts" }
  | { type: "escape" };

export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  target?: EventTarget | null;
  defaultPrevented?: boolean;
}

/** Whether an element takes text input (shortcuts must not fire while typing) */
export function isTypingTarget(target: EventTarget | null | undefined) {
  if (!target || typeof (target as Element).closest !== "function") {
    return false;
  }
  const el = target as HTMLElement;
  if (el.isContentEditable) {
    return true;
  }
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (tag === "INPUT") {
    const type = ((el as HTMLInputElement).type || "text").toLowerCase();
    // Sliders, checkboxes and buttons don't take text; arrows on a focused slider are handled by the slider itself
    return ![
      "button",
      "checkbox",
      "radio",
      "range",
      "submit",
      "reset",
      "file",
      "color",
      "image",
    ].includes(type);
  }
  return Boolean(el.closest('[contenteditable="true"], [role="textbox"]'));
}

/** Whether the event happened inside a modal dialog (shortcuts are off while one is open) */
export function isInModal(target: EventTarget | null | undefined) {
  if (!target || typeof (target as Element).closest !== "function") {
    return false;
  }
  return Boolean((target as Element).closest('[aria-modal="true"]'));
}

/**
 * Whether the event happened inside an area that handles its own keys (`data-no-shortcuts`, e.g. the chat panel over
 * the player: Space on a reaction button presses it instead of pausing the video).
 */
export function isInNoShortcutZone(target: EventTarget | null | undefined) {
  if (!target || typeof (target as Element).closest !== "function") {
    return false;
  }
  return Boolean((target as Element).closest("[data-no-shortcuts]"));
}

/** What handles Space, Enter or the arrows itself (Mantine's switches, segmented controls and chips are inputs) */
const CONTROL_SELECTOR = [
  "button",
  "a[href]",
  "summary",
  "input",
  ...[
    "button",
    "link",
    "switch",
    "checkbox",
    "radio",
    "menuitem",
    "menuitemradio",
    "menuitemcheckbox",
    "tab",
    "option",
    "slider",
    "separator",
  ].map((role) => `[role="${role}"]`),
].join(",");

/**
 * Controls that got the focus from a click. `:focus-visible` alone can't tell once a key is down: Chrome then matches
 * it for a clicked control too.
 */
const clicked = new WeakSet<Element>();

/** Keeps track of how the document's controls get the focus, for resolveShortcut. Returns the function that stops it. */
export function trackControlFocus(doc: Document): () => void {
  const onFocus = (e: Event) => {
    const el = e.target as Element;
    if (el.matches(":focus-visible")) {
      clicked.delete(el);
    } else {
      clicked.add(el);
    }
  };
  // A click on what the keyboard had focused (or its label) doesn't move the focus
  const onPointerDown = (e: Event) => {
    const active = doc.activeElement;
    const target = e.target as Element | null;
    if (
      active &&
      target?.closest &&
      (active.contains(target) || target.closest("label")?.control === active)
    ) {
      clicked.add(active);
    }
  };
  doc.addEventListener("focusin", onFocus, true);
  doc.addEventListener("pointerdown", onPointerDown, true);
  return () => {
    doc.removeEventListener("focusin", onFocus, true);
    doc.removeEventListener("pointerdown", onPointerDown, true);
  };
}

/** Whether the key belongs to a control someone moved to with the keyboard (not one they clicked) */
function isForFocusedControl(e: KeyLike) {
  if (!/^( |Enter|Arrow\w+)$/.test(e.key)) {
    return false;
  }
  const el = e.target as Element | null | undefined;
  return Boolean(
    el &&
    typeof el.matches === "function" &&
    el.matches(CONTROL_SELECTOR) &&
    el.matches(":focus-visible") &&
    !clicked.has(el),
  );
}

/**
 * Maps a key press to a player action, or null (typing, modifier chords, unknown keys, and Space, Enter and the arrows
 * on a control focused with the keyboard, which are that control's own).
 */
export function resolveShortcut(e: KeyLike): ShortcutAction | null {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) {
    return null;
  }
  if (e.key === "Escape") {
    return { type: "escape" };
  }
  if (
    isTypingTarget(e.target) ||
    isInModal(e.target) ||
    isInNoShortcutZone(e.target) ||
    isForFocusedControl(e)
  ) {
    return null;
  }
  const isSlider =
    (e.target as HTMLInputElement | null)?.tagName === "INPUT" &&
    (e.target as HTMLInputElement).type === "range";
  switch (e.key) {
    case " ":
    case "k":
    case "K":
      return { type: "togglePlay" };
    case "ArrowLeft":
      return isSlider ? null : { type: "seekBy", seconds: -10 };
    case "ArrowRight":
      return isSlider ? null : { type: "seekBy", seconds: 10 };
    case "ArrowUp":
      return isSlider ? null : { type: "volumeBy", delta: 0.05 };
    case "ArrowDown":
      return isSlider ? null : { type: "volumeBy", delta: -0.05 };
    case "m":
    case "M":
      return { type: "toggleMute" };
    case "v":
    case "V":
      // Only does something in a voice call (PlayerArea)
      return { type: "toggleCamera" };
    case "f":
    case "F":
      return { type: "toggleFullscreen" };
    case "c":
    case "C":
      // Shift+C: the chat panel over the player; c (or C with caps lock): quick chat / focus the chat input
      return e.shiftKey ? { type: "chatPanel" } : { type: "chat" };
    case "[":
      return { type: "subtitleOffsetBy", delta: -0.1 };
    case "]":
      return { type: "subtitleOffsetBy", delta: 0.1 };
    case "?":
      return { type: "showShortcuts" };
    default:
      return null;
  }
}

/** Rows for the shortcuts overlay */
export const SHORTCUT_GROUPS: { title: string; rows: [string, string[]][] }[] =
  [
    {
      title: "Playback",
      rows: [
        ["Play / pause", ["Space", "k"]],
        ["2× speed for everyone while held", ["hold Space"]],
        ["Back / forward 10 s", ["←", "→"]],
        ["Volume up / down", ["↑", "↓"]],
        ["Mute", ["m"]],
        ["Fullscreen", ["f"]],
        ["Subtitle offset −/+ 0.1 s", ["[", "]"]],
      ],
    },
    {
      title: "Room",
      rows: [
        ["Change video (picker)", ["/"]],
        ["Chat (quick input in fullscreen)", ["c"]],
        ["Chat panel (fullscreen / sidebar hidden)", ["Shift + c"]],
        ["Close menu / exit fullscreen", ["Esc"]],
        ["This overlay", ["?"]],
      ],
    },
    {
      title: "Voice call",
      rows: [
        ["Mute / unmute your mic (instead of the video)", ["m"]],
        ["Camera on / off", ["v"]],
        ["Push to talk (when on in the call panel)", ["hold t"]],
      ],
    },
    {
      title: "Mouse & touch",
      rows: [
        ["Click video", ["play / pause"]],
        ["Double-click video", ["fullscreen"]],
        ["Tap (phone)", ["show / hide controls"]],
        ["Double-tap left / right", ["−10 s / +10 s"]],
      ],
    },
  ];
