// The memory: one dot a note, in the shape Home draws it. Every dot is a hole in the disc and ink outside it, which is
// one `xor` fill, so a dot turns over exactly where the disc's edge crosses it.
import { easeInOut, lerp } from "./math.ts";
import { PAPERS } from "./poses.ts";

export interface Dot {
  x: number;
  y: number;
  r: number;
}
export interface Disc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

/** The logo's units: its disc is 34 across the middle, its holes 4.5 and the amber one 6.5. */
export const MARK = { disc: 34, hole: 4.5, amber: 6.5, at: 13 } as const;
const COUNT = PAPERS.reduce((n, { cols, rows }) => n + cols * rows, 0);

interface Place {
  readonly x: number;
  readonly y: number;
  readonly group: number;
  readonly n: number;
}
export interface Layout {
  /** In disc radiuses, one for each note. `n` is its place among its own part's notes. */
  readonly at: ReadonlyArray<Place>;
  /** The amber dot's own place, near its hole in the logo. */
  readonly amber: { readonly x: number; readonly y: number };
  readonly pitch: number;
}

function lattice(count: number): { pitch: number; at: Array<{ x: number; y: number }> } {
  let pitch = Math.sqrt((Math.PI * 0.9 ** 2) / count) * 1.05;
  for (;;) {
    const reach = 0.915 - pitch * 0.5;
    const at: Array<{ x: number; y: number }> = [];
    for (let row = -12; row <= 12; row++)
      for (let column = -12; column <= 12; column++) {
        // Off by half, so the disc has a flat of dots on each side and none on its own.
        const [x, y] = [(column + 0.5) * pitch, (row + 0.5) * pitch];
        if (Math.hypot(x, y) <= reach) at.push({ x, y });
      }
    if (at.length >= count)
      return {
        pitch,
        at: at.toSorted((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y)).slice(0, count),
      };
    pitch *= 0.985;
  }
}

/** Shares the places out so each part of the memory lies around the logo's hole it will become. */
export function layout(): Layout {
  const { pitch, at } = lattice(COUNT + 1);
  const home = MARK.at / MARK.disc;
  const near = at.toSorted((a, b) => Math.hypot(a.x - home, a.y - home) - Math.hypot(b.x - home, b.y - home));
  const [amber = { x: 0, y: 0 }, ...rest] = near;
  const holes = PAPERS.map(({ hole: [x, y] }) => ({ x: x / MARK.disc, y: y / MARK.disc }));
  const cost = (p: { x: number; y: number }, g: number) =>
    (p.x - (holes[g]?.x ?? 0)) ** 2 + (p.y - (holes[g]?.y ?? 0)) ** 2;
  const mine = PAPERS.flatMap(({ cols, rows }, g) => Array.from({ length: cols * rows }, () => g));
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (let i = 0; i < rest.length; i++)
      for (let j = i + 1; j < rest.length; j++) {
        const [a, b, ga = 0, gb = 0] = [rest[i], rest[j], mine[i], mine[j]];
        if (!a || !b || ga === gb || cost(a, ga) + cost(b, gb) <= cost(a, gb) + cost(b, ga) + 1e-9) continue;
        mine[i] = gb;
        mine[j] = ga;
        moved = true;
      }
    if (!moved) break;
  }
  const places = PAPERS.flatMap((_, group) =>
    rest
      .filter((__, i) => mine[i] === group)
      .toSorted((a, b) => a.y - b.y || a.x - b.x)
      .map((p, n) => ({ ...p, group, n })),
  );
  return { at: places, amber, pitch };
}

const TAU = Math.PI * 2;

export class Cloud {
  readonly #context: CanvasRenderingContext2D;
  #ratio = 1;
  #width = 0;
  #height = 0;
  ink = "#000";
  #empty = true;

  readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser draws no canvas");
    this.#context = context;
  }
  size(width: number, height: number) {
    this.#ratio = Math.min(2, devicePixelRatio || 1);
    this.#width = width;
    this.#height = height;
    this.canvas.width = Math.round(width * this.#ratio);
    this.canvas.height = Math.round(height * this.#ratio);
  }
  clear() {
    if (this.#empty) return;
    this.#empty = true;
    this.#context.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
    this.#context.clearRect(0, 0, this.#width, this.#height);
  }
  /** `faint`: how far the dots that aren't lit sink into the disc. `lit` are drawn in amber, as strongly as `glow`. */
  draw(disc: Disc | undefined, dots: ReadonlyArray<Dot>, lit: ReadonlyArray<Dot> = [], faint = 0, glow = 1) {
    const c = this.#context;
    this.clear();
    this.#empty = false;
    c.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
    c.fillStyle = this.ink;
    if (disc && disc.r > 0.2) {
      c.beginPath();
      c.arc(disc.x, disc.y, disc.r, 0, TAU);
      c.fill();
      c.globalCompositeOperation = "xor";
    }
    const fill = (some: ReadonlyArray<Dot>) => {
      c.beginPath();
      for (const { x, y, r } of some) {
        if (r <= 0.05) continue;
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
      c.fill();
    };
    c.globalAlpha = 1 - faint;
    fill(dots);
    c.globalAlpha = 1;
    if (lit.length > 0) {
      fill(lit);
      c.globalCompositeOperation = "source-over";
      c.globalAlpha = glow;
      c.fillStyle = "#ffb000";
      fill(lit);
      c.globalAlpha = 1;
    }
    c.globalCompositeOperation = "source-over";
  }
}

/** The pointer is a loupe: dots under it swell and make room. */
export function loupe(dot: Dot, pointer: { x: number; y: number; on: number }, reach: number): Dot {
  if (pointer.on < 0.01) return dot;
  const [dx, dy] = [dot.x - pointer.x, dot.y - pointer.y];
  const far = Math.hypot(dx, dy);
  if (far > reach) return dot;
  const near = easeInOut(1 - far / reach) * pointer.on;
  const push = (near * (1 - near) * reach * 0.34) / (far || 1);
  return { x: dot.x + dx * push, y: dot.y + dy * push, r: dot.r * lerp(1, 1.42, near) };
}
