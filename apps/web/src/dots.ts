export interface Dot {
  readonly x: number;
  readonly y: number;
}

export interface Dots {
  /** From one dot to the next. */
  readonly pitch: number;
  readonly at: ReadonlyArray<Dot>;
}

/** The disc's own units: it is drawn from -HALF to HALF, whatever size it has on the page. */
export const HALF = 164;
const ROOM = 150;
const DOT = 0.345;
const NEWEST = 0.5;

/** The mark's own dots (Mark.tsx), in these units. The seventh is its large one. */
const UNIT = HALF / 34;
const MARK: ReadonlyArray<Dot> = [
  [-13, -13],
  [0, -13],
  [13, -13],
  [-13, 0],
  [0, 0],
  [-13, 13],
  [13, 13],
].map(([x = 0, y = 0]) => ({ x: x * UNIT, y: y * UNIT }));
const WIDEST = 13 * UNIT;

/** The places of a grid that fall inside the disc, whole dots only. */
function inside(pitch: number, dx: number, dy: number): Array<Dot> {
  const reach = ROOM - pitch * NEWEST;
  const most = Math.ceil(reach / pitch) + 1;
  const found: Array<Dot> = [];
  for (let row = -most; row <= most; row++)
    for (let column = -most; column <= most; column++) {
      const [x, y] = [(column + dx) * pitch, (row + dy) * pitch];
      if (Math.hypot(x, y) <= reach) found.push({ x, y });
    }
  return found;
}

/** One dot for each note, as large as fits, in the order a page is read. Seven are the Kipi mark. */
export function dotsFor(count: number): Dots {
  if (count === MARK.length) return { pitch: WIDEST, at: MARK };
  if (count === 0) return { pitch: WIDEST, at: [] };
  // What a full disc of them would take, which is always a little too much to fit.
  let pitch = Math.min(WIDEST, Math.sqrt((Math.PI * ROOM ** 2) / count) * 1.05);
  for (;;) {
    for (const [dx, dy] of [
      [0, 0],
      [0.5, 0],
      [0, 0.5],
      [0.5, 0.5],
    ] as const) {
      const places = inside(pitch, dx, dy);
      if (places.length < count) continue;
      const at = places
        .toSorted((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))
        .slice(0, count)
        .toSorted((a, b) => a.y - b.y || a.x - b.x);
      return { pitch, at };
    }
    pitch *= 0.985;
  }
}

/** Many dots as one path, so a record of thousands is still one drawing. */
export function pathOf({ pitch, at }: Dots, which: Iterable<number>, newest: number | undefined): string {
  let path = "";
  for (const i of which) {
    const dot = at[i];
    if (!dot) continue;
    const r = pitch * (i === newest ? NEWEST : DOT);
    const d = (2 * r).toFixed(2);
    path += `M${(dot.x - r).toFixed(2)} ${dot.y.toFixed(2)}a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${d} 0a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 -${d} 0z`;
  }
  return path;
}

/** The dot under a finger, or the nearest within reach of one. */
export function dotNear({ pitch, at }: Dots, x: number, y: number): number | undefined {
  let best: number | undefined;
  let least = Math.max(pitch, 14);
  for (const [i, dot] of at.entries()) {
    const far = Math.hypot(dot.x - x, dot.y - y);
    if (far >= least) continue;
    least = far;
    best = i;
  }
  return best;
}
