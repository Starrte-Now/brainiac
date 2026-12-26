// Your apps, your AIs and Kipi, scrubbed by scroll. Each fact leaves its app, goes through an AI and into
// Kipi, which writes it down. A line is there only once something has gone along it. Then the apps
// leave, each AI's tile turns over into a bot, and one of the bots answers from Kipi.
import { easeInOut, easeOut, one, progress } from "./math.ts";

interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Web {
  readonly size: (width: number, height: number, wide: boolean) => void;
  readonly draw: (scrolled: number) => void;
  readonly hub: HTMLElement;
  /** Where the pinned part starts and how far it scrolls. */
  readonly span: () => { readonly from: number; readonly length: number };
}

/** The scene's own clock. Each fact takes `TRIP`, and leaves `APART` after the one before. */
const FACTS = 0.8;
const APART = 0.4;
const TRIP = 0.75;
/** When the apps leave and the tiles turn over, and when the bot in the middle is asked. */
const OUT = 3.35;
const ASK = 4.15;
const END = 6.2;
const BOT = 1;

/** Shows a line as far as something has gone along it. */
const trace = (path: Element | undefined, drawn: number, seen: number) => {
  path?.setAttribute("stroke-dashoffset", String(1 - drawn));
  path?.setAttribute("opacity", String(drawn > 0 ? seen : 0));
};

export function startWeb(): Web {
  const section = one(".web");
  const heading = one("h2", section);
  const map = one(".map", section);
  const ways = one(".ways", map);
  const hub = one(".hub", map);
  const pulse = one(".ask", map);
  const logo = one(".logo", map);
  const kept = one(".kept", map);
  const [chat, question, reply] = [one(".chat", map), one(".mail", map), one(".reply", map)];
  const says = [...section.querySelectorAll<HTMLElement>(".says p")];
  const ais = [...map.querySelectorAll<HTMLElement>(".ais li")].map((li) =>
    [...li.children].map((face) => ({ tile: one("span", face), name: one("b", face) })),
  );
  const rows = [...map.querySelectorAll<HTMLElement>(".kept dl > div")];
  const facts = [...map.querySelectorAll<HTMLElement>(".apps li")].map((card, i) => ({
    card,
    icon: one("img", card),
    via: Number(card.dataset["via"]),
    row: Number(card.dataset["row"]),
    moving: [...map.querySelectorAll<HTMLElement>(".fact")][i] ?? card,
    landed: one(`[data-app="${i}"]`, map),
  }));
  let [height, wide] = [0, true];
  let starts: ReadonlyArray<Point> = [];
  let tiles: ReadonlyArray<Point> = [];
  /** Where each AI hands over to Kipi: its mark on a computer, and straight down into the note on a phone. */
  let gates: ReadonlyArray<Point> = [];
  /** Kipi's mark, the hole in it where the amber dot lives, and the edges of the email and of the answer to it. */
  let [mark, home, email, answer]: [Point, Point, Point, Point] = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  /** From each app to its AI, from each AI to Kipi, from the email to the bot, and from the bot to its answer. */
  let [reading, saving]: [ReadonlyArray<Element>, ReadonlyArray<Element>] = [[], []];
  let [asking, telling]: [Element | undefined, Element | undefined] = [undefined, undefined];

  /** The middle of `el` in the map, wherever its own transform has put it. */
  const middle = (el: HTMLElement): Point => {
    let [x, y] = [el.offsetWidth / 2, el.offsetHeight / 2];
    for (let at: Element | null = el; at instanceof HTMLElement && at !== map; at = at.offsetParent) {
      x += at.offsetLeft;
      y += at.offsetTop;
    }
    return { x, y };
  };
  /** A line leaves and arrives along the way the scene reads: across on a computer, down on a phone. */
  const bends = (a: Point, b: Point): readonly [Point, Point] => {
    const [mx, my] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
    return wide
      ? [
          { x: mx, y: a.y },
          { x: mx, y: b.y },
        ]
      : [
          { x: a.x, y: my },
          { x: b.x, y: my },
        ];
  };
  const along = (a: Point, b: Point, t: number): Point => {
    const [c, d] = bends(a, b);
    const s = 1 - t;
    const on = (p: number, q: number, r: number, e: number) =>
      s ** 3 * p + 3 * s * s * t * q + 3 * s * t * t * r + t ** 3 * e;
    return { x: on(a.x, c.x, d.x, b.x), y: on(a.y, c.y, d.y, b.y) };
  };
  const line = (a: Point, b: Point) => {
    const [c, d] = bends(a, b);
    return `<path pathLength="1" d="M${a.x} ${a.y}C${c.x} ${c.y} ${d.x} ${d.y} ${b.x} ${b.y}"/>`;
  };
  const put = (el: HTMLElement, { x, y }: Point, scale = 1) => {
    el.style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-50%) scale(${scale})`;
  };

  const span = () => ({
    from: section.offsetTop + heading.offsetHeight,
    length: section.offsetHeight - heading.offsetHeight - height,
  });

  function draw(scrolled: number) {
    const { from, length } = span();
    if (scrolled < from - height || scrolled > from + length + height) return;
    const at = progress(scrolled, from, from + length) * END;
    const coming = progress(scrolled, from - height * 0.55, from);
    for (const [i, said] of says.entries()) {
      const [starting, stops] = [[-1, 0.7, OUT][i] ?? 0, [0.7, OUT, 99][i] ?? 99];
      const seen = progress(at, starting, starting + 0.2) * (1 - progress(at, stops - 0.18, stops));
      said.style.opacity = String(seen);
      said.style.transform = `translate3d(0,${(1 - progress(at, starting, starting + 0.25)) * 26 - progress(at, stops - 0.18, stops) * 26}px,0)`;
    }
    const gone = easeInOut(progress(at, OUT, OUT + 0.35));
    const bump = ais.map(() => 0);
    const has = rows.map(() => 0);
    const saved = tiles.map(() => 0);
    let taken = 0;
    for (const [i, { card, via, row, moving, landed }] of facts.entries()) {
      const here = easeOut(progress(coming, 0.1 + i * 0.13, 0.48 + i * 0.13));
      const leaving = easeInOut(progress(at, OUT + i * 0.03, OUT + 0.28 + i * 0.03));
      const leaves = FACTS + i * APART;
      const trip = progress(at, leaves, leaves + TRIP);
      const lift = Math.sin(progress(at, leaves - 0.12, leaves + 0.22) * Math.PI);
      card.style.opacity = String(here * (1 - leaving));
      card.style.transform = `translate3d(${-leaving * 60}px,${(1 - here) * 70}px,0) rotate(${(1 - here) * (i % 2 ? 4 : -4)}deg) scale(${1 + lift * 0.035})`;
      const [start, ai] = [starts[i], tiles[via]];
      const [out, back] = [easeInOut(progress(trip, 0, 0.5)), easeInOut(progress(trip, 0.5, 1))];
      const travelling = trip > 0 && trip < 1;
      moving.style.visibility = travelling ? "visible" : "hidden";
      if (travelling && start && ai)
        put(
          moving,
          trip < 0.5 ? along(start, ai, out) : along(ai, gates[via] ?? mark, back),
          Math.min(1, trip * 12) * (1.25 - progress(trip, 0.88, 1) * 0.95),
        );
      trace(reading[i], out, 1 - gone);
      saved[via] = Math.max(saved[via] ?? 0, back);
      bump[via] = Math.max(bump[via] ?? 0, 1 - Math.min(1, Math.abs(trip - 0.5) * 5));
      taken = Math.max(taken, 1 - Math.min(1, Math.abs(at - leaves - TRIP) * 9));
      const written = progress(at, leaves + TRIP, leaves + TRIP + 0.2);
      has[row] = Math.max(has[row] ?? 0, written);
      landed.style.opacity = String(written);
      landed.style.transform = `scale(${0.4 + easeOut(written) * 0.6})`;
    }
    logo.style.transform = `scale(${1 + taken * 0.07})`;
    const asked = progress(at, ASK, ASK + 0.55);
    const told = progress(at, ASK + 0.65, ASK + 1.2);
    bump[BOT] = Math.max(
      bump[BOT] ?? 0,
      1 - Math.min(1, Math.abs(asked - 0.5) * 4),
      1 - Math.min(1, Math.abs(told - 0.5) * 4),
    );
    for (const [i, faces] of ais.entries()) {
      const starting = OUT + 0.12 + i * 0.1;
      const turned = easeInOut(progress(at, starting, starting + 0.42));
      const edge = Math.abs(Math.cos(turned * Math.PI));
      const grown = 1 + (bump[i] ?? 0) * 0.16 + (1 - edge) * 0.08;
      for (const [side, { tile, name }] of faces.entries()) {
        tile.style.visibility = turned < 0.5 === (side === 0) ? "visible" : "hidden";
        tile.style.transform = `scale(${edge * grown},${grown})`;
        name.style.opacity = String(progress(side ? turned : 1 - turned, 0.55, 1));
      }
    }
    for (const [i, row] of rows.entries()) row.style.setProperty("--has", String(has[i] ?? 0));
    const open = easeOut(progress(at, OUT + 0.15, OUT + 0.45));
    chat.style.visibility = open > 0 ? "visible" : "hidden";
    question.style.opacity = String(open);
    question.style.transform = `translate3d(0,${(1 - open) * 34}px,0)`;
    const wrote = progress(at, ASK + 1.15, ASK + 1.45);
    reply.style.opacity = String(wrote);
    reply.style.transform = `translate3d(0,${(1 - easeOut(wrote)) * 24}px,0)`;
    trace(asking, easeInOut(progress(asked, 0, 0.5)), 1);
    trace(telling, easeInOut(progress(told, wide ? 0.5 : 0.67, 1)), 1);
    for (const [i, path] of saving.entries())
      if (i === BOT && asked > 0) trace(path, easeInOut(progress(asked, 0.5, 1)), 1);
      else trace(path, saved[i] ?? 0, 1 - gone);
    // The question goes to Kipi through the bot, and the amber dot, Kipi's own, brings the answer back.
    const [bot, gate] = [tiles[BOT] ?? home, gates[BOT] ?? home];
    const run = (t: number, ...stops: ReadonlyArray<Point>) => {
      const legs = stops.length - 1;
      const leg = Math.min(legs - 1, Math.floor(t * legs));
      return along(stops[leg] ?? home, stops[leg + 1] ?? home, easeInOut(t * legs - leg));
    };
    pulse.style.visibility = asked > 0 && asked < 1 ? "visible" : "hidden";
    put(pulse, run(asked, email, bot, gate));
    put(hub, wide ? run(told, home, bot, answer) : run(told, home, gate, bot, answer));
  }

  function size(w: number, h: number, isWide: boolean) {
    [height, wide] = [h, isWide];
    map.style.fontSize = `${wide ? Math.min(h / 62, w / 100) : Math.min(map.clientHeight / 59, w / 35)}px`;
    tiles = ais.map(([face]) => (face ? middle(face.tile) : home));
    // The logo's last hole, where the amber dot sits.
    mark = middle(logo);
    const across = logo.offsetWidth;
    const top = middle(kept).y - kept.offsetHeight / 2;
    gates = tiles.map(({ x }) => (wide ? mark : { x, y: top }));
    home = { x: mark.x + across * 0.191, y: mark.y + across * 0.191 };
    hub.style.width = hub.style.height = `${across * 0.2}px`;
    const edge = (card: HTMLElement): Point => {
      const { x, y } = middle(card);
      return wide ? { x: x + card.offsetWidth / 2, y } : { x, y: y + card.offsetHeight / 2 };
    };
    [email, answer] = [edge(question), edge(reply)];
    // Facts leave from the edge of their own card. On a phone the cards are stacked, so from under the last one.
    const cards = facts.map(({ card }) => ({ at: middle(card), w: card.offsetWidth, h: card.offsetHeight }));
    const last = cards.at(-1);
    starts = cards.map(({ at, w: broad }) =>
      wide || !last ? { x: at.x + broad / 2, y: at.y } : { x: last.at.x, y: last.at.y + last.h / 2 },
    );
    ways.innerHTML = [
      ...starts.map((a, i) => line(a, tiles[facts[i]?.via ?? 0] ?? mark)),
      ...tiles.map((a, i) => line(a, gates[i] ?? mark)),
      line(email, tiles[BOT] ?? mark),
      line(tiles[BOT] ?? mark, answer),
    ].join("");
    const paths = [...ways.children];
    reading = paths.slice(0, starts.length);
    saving = paths.slice(starts.length, -2);
    [asking, telling] = paths.slice(-2);
  }
  return { size, draw, hub, span };
}
