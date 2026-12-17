import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Row, SkeletonCards, useInView } from "./Row";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** An IntersectionObserver the test drives */
function fakeObserver() {
  const observers: {
    cb: IntersectionObserverCallback;
    disconnect: () => void;
  }[] = [];
  class IO {
    cb: IntersectionObserverCallback;
    disconnected = false;
    constructor(cb: IntersectionObserverCallback) {
      this.cb = cb;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  }
  vi.stubGlobal("IntersectionObserver", IO);
  return {
    fire: (isIntersecting: boolean) =>
      observers.forEach((o) =>
        o.cb(
          [{ isIntersecting } as IntersectionObserverEntry],
          o as unknown as IntersectionObserver,
        ),
      ),
  };
}

const Seen = () => {
  const [ref, inView] = useInView<HTMLDivElement>();
  return <div ref={ref}>{inView ? "in view" : "not yet"}</div>;
};

describe("useInView", () => {
  it("turns true once the element comes near the viewport", () => {
    const io = fakeObserver();
    render(<Seen />);
    expect(screen.getByText("not yet")).toBeTruthy();
    act(() => io.fire(false));
    expect(screen.getByText("not yet")).toBeTruthy();
    act(() => io.fire(true));
    expect(screen.getByText("in view")).toBeTruthy();
  });

  it("is always true without IntersectionObserver", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    render(<Seen />);
    expect(screen.getByText("in view")).toBeTruthy();
  });
});

describe("Row", () => {
  const metrics = (el: HTMLElement, m: Record<string, number>) => {
    for (const [k, v] of Object.entries(m)) {
      Object.defineProperty(el, k, { configurable: true, value: v });
    }
  };

  it("has a heading and meta, shows the arrows it needs and scrolls by a page", () => {
    const onNearEnd = vi.fn();
    const ro: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          ro.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    const { container } = render(
      <Row id="r" title="Popular movies" meta="2 of 3" onNearEnd={onNearEnd}>
        <SkeletonCards count={2} />
        <SkeletonCards count={1} wide />
      </Row>,
    );
    expect(screen.getByRole("region", { name: "Popular movies" })).toBeTruthy();
    expect(screen.getByText("2 of 3")).toBeTruthy();
    expect(container.querySelectorAll("li")).toHaveLength(3);
    const list = container.querySelector("ul")!;
    const [prev, next] = [...container.querySelectorAll("button")];
    expect(prev.hidden && next.hidden).toBe(true);
    const scrollBy = vi.fn();
    list.scrollBy = scrollBy as unknown as typeof list.scrollBy;
    metrics(list, { scrollLeft: 0, clientWidth: 1000, scrollWidth: 4000 });
    onNearEnd.mockClear();
    act(() => ro[0]());
    expect(prev.hidden).toBe(true);
    expect(next.hidden).toBe(false);
    expect(onNearEnd).not.toHaveBeenCalled();
    fireEvent.click(next);
    expect(scrollBy).toHaveBeenCalledWith({ left: 850, behavior: "smooth" });
    metrics(list, { scrollLeft: 2600 });
    fireEvent.scroll(list);
    expect(prev.hidden).toBe(false);
    expect(onNearEnd).toHaveBeenCalled();
    fireEvent.click(prev);
    expect(scrollBy).toHaveBeenLastCalledWith({
      left: -850,
      behavior: "smooth",
    });
  });
});
