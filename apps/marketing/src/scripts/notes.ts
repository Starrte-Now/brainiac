// A note typed by scrolling, with the amber dot as its cursor. A file lands beside it, a line goes
// in the diary, then the dot marks what the AI took from each.
import { easeInOut, easeOut, lerp, one, progress } from "./math.ts";

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}
export interface Notes {
  readonly size: (width: number, height: number, wide: boolean) => void;
  readonly draw: (scrolled: number) => void;
  /** Where the amber dot is: the cursor, then the highlighter's tip, then the mark beside the sources. */
  readonly pen: () => Box;
  /** Where the pinned part starts and how far it scrolls. */
  readonly span: () => { readonly from: number; readonly length: number };
}

/** The scene's own clock. */
const TYPED = [0.05, 1.35] as const;
const DROP = [1.5, 2] as const;
const DIARY = [2.15, 2.45] as const;
const CONFIDED = [2.4, 3.05] as const;
const ASIDE = [3.25, 3.65] as const;
const ASKED = 3.55;
const MARKS = [
  [3.9, 4.1],
  [4.32, 4.52],
  [4.74, 4.94],
] as const;
const REPLY = 5.05;
const END = 6;
const SAYS = [-1, DROP[0] - 0.1, DIARY[0] - 0.05, ASIDE[0], 99] as const;
/** How the note, the file and the diary lie, in degrees. */
const TILT = [0, 2.5, -2] as const;

/** When each line is typed, one after another, by how long it is. */
const pace = (lines: ReadonlyArray<HTMLElement>, from: number, to: number) => {
  const all = lines.reduce((sum, line) => sum + line.textContent.length, 0);
  let typed = 0;
  return lines.map((line) => {
    const starts = lerp(from, to, typed / all);
    typed += line.textContent.length;
    return { line, starts, stops: lerp(from, to, typed / all) };
  });
};

const written = (sheet: HTMLElement) => [...sheet.querySelectorAll<HTMLElement>(".type > span")];

/** A point along a tilted line, from its left end at 0 to its right at 1: the top of the line there. */
const topAt = (el: HTMLElement, tilt: number, t: number) => {
  const { top, height: tall } = el.getBoundingClientRect();
  return top + (tall - el.offsetHeight) * (tilt < 0 ? 1 - t : t);
};
const between = (a: Box, b: Box, t: number): Box => ({
  left: lerp(a.left, b.left, t),
  top: lerp(a.top, b.top, t) - Math.sin(t * Math.PI) * 24,
  width: lerp(a.width, b.width, t),
  height: lerp(a.height, b.height, t),
});
export function startNotes(): Notes {
  const section = one(".notes");
  const heading = one("h2", section);
  const map = one(".map", section);
  const desk = one(".desk2", map);
  const [note, file, diary] = [one(".note", map), one(".file", map), one(".diary", map)];
  const chat = one(".chat", map);
  const [question, reply, saved] = [one(".me", chat), one(".reply", chat), one(".saved", note)];
  const [asks, took] = [one("em", diary), one(".took", diary)];
  const said = [...section.querySelectorAll<HTMLElement>(".says p")];
  const lines = [...pace(written(note), ...TYPED), ...pace(written(diary), ...CONFIDED)];
  const inks = [...desk.querySelectorAll<HTMLElement>("u")];
  const quotes = [...reply.querySelectorAll<HTMLElement>("s")];
  const end = one("[data-end]", reply);
  let [height, wide, at] = [0, true, 0];
  /** How far across its line each letter ends. */
  let ends: ReadonlyArray<ReadonlyArray<number>> = [];
  /** From where the desk rests beside the answer to the middle, where it is until there is one. */
  let middle = { x: 0, y: 0 };

  const span = () => ({
    from: section.offsetTop + heading.offsetHeight,
    length: section.offsetHeight - heading.offsetHeight - height,
  });
  /** How many letters of a line are there. */
  const count = (i: number) => {
    const { line, starts, stops } = lines[i] ?? { line: note, starts: 0, stops: 1 };
    return Math.round(progress(at, starts, stops) * line.textContent.length);
  };

  function draw(scrolled: number) {
    const { from, length } = span();
    if (scrolled < from - height || scrolled > from + length + height) return;
    at = progress(scrolled, from, from + length) * END;
    const coming = easeOut(progress(scrolled, from - height * 0.6, from - height * 0.05));
    for (const [i, line] of said.entries()) {
      const [starts, stops] = [SAYS[i] ?? 0, SAYS[i + 1] ?? 99];
      const [came, went] = [progress(at, starts, starts + 0.2), progress(at, stops - 0.16, stops)];
      line.style.opacity = String(came * (1 - went));
      line.style.transform = `translate3d(0,${(1 - came) * 26 - went * 26}px,0)`;
    }
    const aside = 1 - easeInOut(progress(at, ...ASIDE));
    desk.style.transform = `translate3d(${middle.x * aside}px,${middle.y * aside}px,0)`;
    for (const [i, { line }] of lines.entries())
      line.style.clipPath = `inset(-20% ${(ends[i]?.at(-1) ?? 0) - (ends[i]?.[count(i)] ?? 0)}px -20% 0)`;
    saved.style.opacity = String(progress(at, TYPED[1], TYPED[1] + 0.12));
    // The file falls, and the note gives a little under it.
    const fell = progress(at, ...DROP);
    const down = fell < 0.72 ? (fell / 0.72) ** 2 : 1;
    const give = Math.sin(progress(fell, 0.72, 1) * Math.PI);
    file.style.visibility = fell > 0 ? "visible" : "hidden";
    file.style.transform = `translate3d(0,${(down - 1) * height * 0.95 - give * 7}px,0) rotate(${lerp(-16, TILT[1], down)}deg)`;
    note.style.transform = `translate3d(0,${(1 - coming) * height * 0.24 + give * 6}px,0) rotate(${-give * 0.7}deg)`;
    const slid = easeOut(progress(at, ...DIARY));
    diary.style.visibility = slid > 0 ? "visible" : "hidden";
    diary.style.opacity = String(Math.min(1, slid * 2));
    diary.style.transform = `translate3d(${(slid - 1) * 90}px,${(1 - slid) * height * 0.3}px,0) rotate(${lerp(-12, TILT[2], slid)}deg)`;
    asks.style.opacity = String(1 - progress(at, CONFIDED[0], CONFIDED[0] + 0.04));
    const filed = easeOut(progress(at, MARKS[2][1], MARKS[2][1] + 0.16));
    took.style.opacity = String(filed);
    took.style.transform = `translate3d(0,${(1 - filed) * 10}px,0)`;
    for (const [i, [starts, stops]] of MARKS.entries()) {
      const ink = inks[i];
      const quote = quotes[i];
      if (ink)
        ink.style.clipPath = `inset(0 ${(1 - easeInOut(progress(at, starts, stops))) * 100}% 0 0 round .9em)`;
      const told = easeInOut(progress(at, REPLY + 0.2 + i * 0.1, REPLY + 0.4 + i * 0.1));
      quote?.style.setProperty("background-size", `${told * 100}% 100%`);
    }
    for (const [el, starts, far] of [
      [question, ASKED, 30],
      [reply, REPLY, 26],
    ] as const) {
      const seen = easeOut(progress(at, starts, starts + 0.28));
      el.style.visibility = seen > 0 ? "visible" : "hidden";
      el.style.opacity = String(seen);
      el.style.transform = `translate3d(0,${(1 - seen) * far}px,0)`;
    }
  }

  const cursor = (): Box => {
    const i = Math.max(
      0,
      lines.findLastIndex(({ starts }) => at >= starts),
    );
    const line = lines[i]?.line ?? note;
    const [x, whole, tall] = [ends[i]?.[count(i)] ?? 0, ends[i]?.at(-1) ?? 1, line.offsetHeight];
    const thick = Math.max(3, tall * 0.1);
    return {
      left: line.getBoundingClientRect().left + x + thick,
      top: topAt(line, diary.contains(line) ? TILT[2] : 0, x / whole) + tall * 0.1,
      width: thick,
      height: tall * 0.8,
    };
  };
  const tip = (i: number, swept: number): Box => {
    const ink = inks[i] ?? note;
    const { left, right } = ink.getBoundingClientRect();
    const thick = ink.offsetHeight;
    return {
      left: lerp(left, right - thick, swept),
      top: topAt(ink, TILT[i] ?? 0, swept),
      width: thick,
      height: thick,
    };
  };
  function pen(): Box {
    let before = cursor;
    let left = MARKS[0][0] - 0.24;
    for (const [i, [starts, stops]] of MARKS.entries()) {
      if (at < left) return before();
      if (at < starts) return between(before(), tip(i, 0), easeInOut(progress(at, left, starts)));
      if (at < stops) return tip(i, easeInOut(progress(at, starts, stops)));
      [before, left] = [() => tip(i, 1), stops];
    }
    return between(before(), end.getBoundingClientRect(), easeInOut(progress(at, left + 0.12, left + 0.45)));
  }

  function size(w: number, h: number, isWide: boolean) {
    [height, wide] = [h, isWide];
    map.style.fontSize = `${wide ? Math.min(h / 62, w / 100) : Math.min(map.clientHeight / 62, w / 39)}px`;
    middle = wide
      ? { x: (map.clientWidth - desk.offsetWidth) / 2 - desk.offsetLeft, y: 0 }
      : { x: 0, y: (map.clientHeight - desk.offsetHeight) / 2 - desk.offsetTop };
    ends = lines.map(({ line }) => {
      const words = line.firstChild;
      if (!words) return [0];
      const range = document.createRange();
      return Array.from({ length: line.textContent.length + 1 }, (_, i) => {
        range.setStart(words, 0);
        range.setEnd(words, i);
        return i === 0 ? 0 : range.getBoundingClientRect().width;
      });
    });
  }
  return { size, draw, pen, span };
}
