// The landing page's one scroll-driven scene, and the amber dot that runs through the whole page: the headline's full
// stop becomes a highlighter, a decimal point, a text cursor, the privacy handle and the last hole in the logo.
import { easeInOut, easeOut, lerp, one, progress } from "./math.ts";
import { OUTS, PILE, poseAt, tracks } from "./poses.ts";

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** A place the dot rests, between two scroll positions. `pop`: it appears there instead of travelling in. */
interface Stop {
  readonly box: () => Box;
  readonly from: number;
  readonly to: number;
  readonly pop?: true;
  readonly hidden?: () => boolean;
}

/** When each caption is on screen, as story progress. The last one stays. */
const CAPTIONS = [
  [0.12, 0.27],
  [0.3, 0.41],
  [0.47, 0.6],
  [0.72, 2],
] as const;

/** Drawn this much larger than shown, so its close-up stays sharp. */
const CLOSE_UP = 1.75;
const WIDE = matchMedia("(min-width: 821px)");

const stopAt = (name: string) => one(`[data-stop=${name}]`);
const boxOf = (el: Element) => () => el.getBoundingClientRect();
/** Down the page, whatever the scroll. */
const downPage = (el: Element) => el.getBoundingClientRect().top + scrollY;

export interface Story {
  /** Something the dot rests on moved without a scroll. */
  readonly changed: () => void;
}

export function startStory(still: boolean, onFrame: () => void): Story {
  const root = document.documentElement;
  const dot = one("#dot");
  const story = one(".story");
  const stage = one(".stage");
  const quiet = one(".quiet");
  const pile = PILE.map((name) => ({ name, el: one(`[data-paper=${name}]`, stage) }));
  const outs = OUTS.map((name) => {
    const el = one(`[data-out=${name}]`, stage);
    return { name, el, slot: one(".slot", el), fly: one(`[data-fly=${name}]`, stage) };
  });
  const line = one("[data-paper=transcript] [data-line=cgpa]", stage);
  const ink = one("u", line);
  const printed = one("b", line);
  const big = one(".big", stage);
  const check = one(".okd", stage);
  const captions = [...stage.querySelectorAll<HTMLElement>(".caps li")];
  const first = one(".one", quiet);
  const second = one(".two", quiet);

  let width = 0;
  let height = 0;
  let paper = 0;
  let wide = WIDE.matches;
  let path = tracks(wide);
  let stops: ReadonlyArray<Stop> = [];
  let eased = scrollY;
  let raf = 0;

  function place(
    name: (typeof PILE)[number] | (typeof OUTS)[number],
    el: HTMLElement,
    at: number,
    lift: number,
  ) {
    const pose = poseAt(path[name], at, easeInOut);
    el.style.visibility = pose ? "" : "hidden";
    if (!pose) return;
    const scale = pose.scale / (name === "transcript" ? CLOSE_UP : 1);
    el.style.transform = `translate(-50%,-50%) translate3d(${pose.x * paper}px,${pose.y * paper + lift}px,0) scale(${scale}) rotateX(${pose.rx}deg) rotateY(${pose.ry}deg) rotateZ(${pose.rz}deg)`;
    el.style.setProperty("--dim", pose.dim.toFixed(3));
  }

  function number(at: number, view: DOMRect) {
    const rest = wide ? { x: 0.1, y: -0.3, scale: 1 } : { x: -0.62, y: 0.34, scale: 0.74 };
    const leave = easeInOut(progress(at, 0.44, 0.52));
    const from = printed.getBoundingClientRect();
    const shade = Math.round(lerp(29, 255, progress(leave, 0.12, 0.45)));
    big.style.opacity = String(at >= 0.665 ? 0 : progress(at, 0.44, 0.47));
    big.style.color = `rgb(${shade} ${shade} ${shade})`;
    big.style.transform = `translate3d(${lerp(from.left - width / 2, rest.x * paper, leave)}px,${lerp(from.top - view.top + from.height * 0.24 - height * 0.44, rest.y * paper, leave)}px,0) scale(${lerp((from.width * 0.42) / (big.offsetWidth || 1), rest.scale, leave)})`;
    check.style.opacity = String(1 - progress(at, 0.62, 0.65));
    check.style.setProperty("--draw", String(easeOut(progress(at, 0.54, 0.58))));
    check.style.transform = `translate3d(${(wide ? 0.1 : -0.16) * paper}px,${(wide ? 0.36 : 0.92) * paper}px,0)`;

    // The number becomes three, one for each place it's needed.
    for (const [i, { slot, fly }] of outs.entries()) {
      const t = progress(at, 0.66 + i * 0.012, 0.8 + i * 0.012);
      const flying = t > 0 && t < 1;
      slot.style.opacity = t >= 1 ? "1" : "0";
      fly.style.opacity = flying ? "1" : "0";
      if (!flying) continue;
      const to = slot.getBoundingClientRect();
      const move = easeInOut(t);
      const shrink = easeOut(progress(t, 0, 0.55));
      const amber = progress(t, 0, 0.2);
      const x = lerp(width / 2 + rest.x * paper, to.left - view.left, move);
      const y =
        lerp(height * 0.44 + rest.y * paper, to.top - view.top, move) -
        Math.sin(move * Math.PI) * 0.12 * paper;
      const landed = to.width / (fly.offsetWidth || 1);
      fly.style.transform = `translate3d(${x}px,${y}px,0) scale(${lerp(rest.scale, lerp(0.2 * rest.scale, landed, move), shrink)})`;
      fly.style.setProperty("--chip", String(amber));
      fly.style.color = amber > 0.5 ? "#1d1b18" : "#fff";
    }
  }

  function scene(at: number, risen: number) {
    const lift = lerp(-height * 0.51, 0, risen);
    for (const { name, el } of pile) place(name, el, at, lift);
    for (const { name, el } of outs) place(name, el, at, 0);
    // The highlighter grows from where the dot lands, then lets go at its other end.
    const end = easeInOut(progress(at, 0.305, 0.355));
    const start = easeInOut(progress(at, 0.415, 0.455));
    ink.style.clipPath = `inset(0 ${(1 - end) * 100}% 0 ${start * 100}% round .9em)`;
    number(at, stage.getBoundingClientRect());
    for (const [i, caption] of captions.entries()) {
      const [from, to] = CAPTIONS[i] ?? [0, 0];
      const shown = progress(at, from, from + 0.025);
      caption.style.opacity = String(Math.min(shown, 1 - progress(at, to - 0.02, to)));
      caption.style.transform = `translateY(${(1 - easeOut(shown)) * 26}px)`;
    }
  }

  const inkEnd = (right: boolean) => (): Box => {
    const { left, right: edge, top, height: thick } = ink.getBoundingClientRect();
    return { left: right ? edge - thick : left, top, width: thick, height: thick };
  };

  function measure() {
    const top = story.offsetTop;
    const length = story.offsetHeight - height;
    const at = (p: number) => top + p * length;
    const quietLength = quiet.offsetHeight - height;
    const [caret, lens, cost, logo] = [stopAt("caret"), stopAt("lens"), stopAt("cost"), stopAt("logo")];
    const bottom = root.scrollHeight - height;
    stops = [
      { box: boxOf(stopAt("hero")), from: -Infinity, to: height * 0.1 },
      { box: inkEnd(false), from: at(0.295), to: at(0.31) },
      { box: inkEnd(true), from: at(0.45), to: at(0.452) },
      { box: boxOf(one(".pt", big)), from: at(0.5), to: at(0.659) },
      {
        box: boxOf(stopAt("quiet")),
        from: quiet.offsetTop + quietLength * 0.72,
        to: quiet.offsetTop + quietLength * 1.04,
        pop: true,
      },
      {
        box: boxOf(caret),
        from: downPage(caret) - height * 0.62,
        to: downPage(caret) - height * 0.3,
        hidden: () => document.activeElement?.id === "find",
      },
      { box: boxOf(lens), from: downPage(lens) - height * 0.62, to: downPage(lens) - height * 0.36 },
      { box: boxOf(cost), from: downPage(cost) - height * 0.7, to: downPage(cost) - height * 0.45 },
      { box: boxOf(logo), from: Math.min(downPage(logo) - height * 0.6, bottom - 60), to: Infinity },
    ];
  }

  function put({ left, top, width: w, height: h }: Box, shown: boolean) {
    dot.style.opacity = shown ? "1" : "0";
    dot.style.transform = `translate3d(${left}px,${top}px,0) scale(${w / 100},${h / 100})`;
    // Round ends whatever the stretch: a caret is a tall, thin dot.
    dot.style.borderRadius = `50px / ${Math.min(50, (50 * w) / (h || 1))}px`;
  }

  function follow(at: number) {
    const i = Math.max(
      0,
      stops.findLastIndex((stop) => at >= stop.from),
    );
    const here = stops[i];
    const next = stops[i + 1];
    if (!here) return;
    if (!next || at <= here.to) return put(here.box(), !here.hidden?.());
    // Between the highlighter's two ends the highlighter itself is the dot.
    if (i === 1) return put(here.box(), false);
    const to = next.box();
    if (next.pop) {
      const t = easeOut(progress(at, next.from - height * 0.16, next.from));
      const inset = (1 - t) / 2;
      return put(
        {
          left: to.left + to.width * inset,
          top: to.top + to.height * inset,
          width: to.width * t,
          height: to.height * t,
        },
        t > 0,
      );
    }
    const from = here.box();
    const t = easeInOut(progress(at, here.to, next.from));
    put(
      {
        left: lerp(from.left, to.left, t) + Math.sin(t * Math.PI) * (to.top - from.top) * 0.12,
        top: lerp(from.top, to.top, t),
        width: lerp(from.width, to.width, t),
        height: lerp(from.height, to.height, t),
      },
      true,
    );
  }

  function frame() {
    raf = 0;
    const gap = scrollY - eased;
    eased = Math.abs(gap) < 0.4 ? scrollY : eased + gap * 0.2;
    const at = (eased - story.offsetTop) / (story.offsetHeight - height);
    if (at < 1.35) scene(progress(at, 0, 1), progress(eased, 0, story.offsetTop));
    const calm = progress(eased, quiet.offsetTop, quiet.offsetTop + quiet.offsetHeight - height);
    first.style.opacity = String(1 - 0.72 * progress(calm, 0.4, 0.62));
    second.style.opacity = String(progress(calm, 0.42, 0.6));
    onFrame();
    follow(eased);
    if (eased !== scrollY) ask();
  }
  function ask() {
    if (raf === 0) raf = requestAnimationFrame(frame);
  }

  function size() {
    // A phone hides its address bar as you scroll. That alone never moves the page under the reader.
    const barOnly = innerWidth === width && Math.abs(innerHeight - height) < 160;
    if (barOnly && height > 0) return;
    width = innerWidth;
    height = innerHeight;
    wide = WIDE.matches;
    path = tracks(wide);
    paper = Math.min(height * 0.4, width * (wide ? 0.27 : 0.74));
    root.style.setProperty("--vh", `${height}px`);
    root.style.setProperty("--pw", `${paper}px`);
    for (const { name, el } of [...pile, ...outs])
      el.style.fontSize = `${((name === "transcript" ? CLOSE_UP : 1) * paper) / 42}px`;
    if (still) return scene(1, 1);
    measure();
    ask();
  }

  size();
  addEventListener("resize", size);
  if (!still) {
    addEventListener("scroll", ask, { passive: true });
    void document.fonts.ready.then(() => {
      measure();
      ask();
    });
  }
  return {
    changed: () => {
      if (!still) ask();
    },
  };
}
