/** Where a sheet is at one moment of the story: positions in paper widths, angles in degrees, `dim` from 0 to 1. */
export interface Pose {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly rx: number;
  readonly ry: number;
  readonly rz: number;
  readonly dim: number;
}
export interface Key extends Pose {
  readonly at: number;
}
export type Track = readonly [Key, ...Array<Key>];
const REST: Pose = { x: 0, y: 0, scale: 1, rx: 0, ry: 0, rz: 0, dim: 0 };
const key = (at: number, pose: Partial<Pose> = {}): Key => ({ ...REST, ...pose, at });

/** One paper from each part of a life, back to front, with the printed dots it breaks into and the logo's hole its dots end in. */
export const PAPERS = [
  { name: "ielts", part: "studies", cols: 5, rows: 7, hole: [-13, 13] },
  { name: "receipt", part: "home", cols: 3, rows: 7, hole: [13, -13] },
  { name: "card", part: "you", cols: 6, rows: 4, hole: [0, 0] },
  { name: "passport", part: "trips", cols: 5, rows: 4, hole: [-13, 0] },
  { name: "decision", part: "decisions", cols: 6, rows: 6, hole: [0, -13] },
  { name: "project", part: "projects", cols: 5, rows: 7, hole: [-13, -13] },
] as const;
export type Paper = (typeof PAPERS)[number]["name"];
export const OUTS = ["laptop", "browser", "home", "phone"] as const;
export type Out = (typeof OUTS)[number];

/** The questions: where they start, each one's share of the story, and how many there are. */
export const ASK_FROM = 0.462;
export const ASK = 0.0845;
export const ASKED = 4;
/** The story runs on past 1, for the machines. */
export const END = 1.27;

/** The papers lie flat and still from here until they come apart. */
export const FLAT = 0.165;

const fan = (pile: Partial<Pose>, open: Partial<Pose>, flat: Partial<Pose>): Track => [
  key(0, { rx: 58, ...pile }),
  key(0.07, { rx: 40, ...open }),
  key(FLAT, flat),
  key(0.4, flat),
];

/** A machine comes up straight and stands level: only paper lies at an angle. */
const up = (from: number, x: number, y: number, scale: number): Track => [
  key(from, { x, y: 2.7, rx: 22, scale }),
  key(from + 0.09, { x, y, scale }),
  key(END, { x, y: y - 0.025, scale }),
];

export function tracks(wide: boolean): Record<Paper | Out, Track> {
  const p = <T>(w: T, n: T) => (wide ? w : n);
  return {
    ielts: fan(
      { x: 0.24, y: -0.1, rz: 40, dim: 0.12 },
      { x: p(1, 0.4), y: -0.3, rz: 34 },
      p({ x: 1.48, y: -0.16, scale: 0.72, rz: 8 }, { x: 0.36, y: 0.62, scale: 0.42, rz: 7 }),
    ),
    receipt: fan(
      { x: -0.34, y: 0.08, rz: 36, dim: 0.1 },
      { x: p(-0.75, -0.4), y: 0.3, rz: 24 },
      p({ x: -0.6, y: 0.33, scale: 0.72, rz: -6 }, { x: -0.36, y: 0.22, scale: 0.58, rz: -6 }),
    ),
    card: fan(
      { x: 0.36, y: 0.14, rz: -30, dim: 0.05 },
      { x: p(0.8, 0.42), y: 0.35, rz: -20 },
      p({ x: 0.52, y: 0.5, scale: 0.8, rz: 5 }, { x: 0.3, y: 0.12, scale: 0.5, rz: 5 }),
    ),
    passport: fan(
      { x: -0.22, y: -0.04, rz: 14 },
      { x: p(0.35, 0.2), y: -0.45, rz: 2 },
      p({ x: 0.46, y: -0.42, scale: 0.86, rz: -5 }, { x: 0.32, y: -0.72, scale: 0.5, rz: 6 }),
    ),
    decision: fan(
      { x: 0.2, y: 0.06, rz: -16 },
      { x: p(-0.35, -0.25), y: -0.3, rz: -8 },
      p({ x: -0.58, y: -0.52, scale: 0.6, rz: 5 }, { x: 0.3, y: -0.3, scale: 0.44, rz: -4 }),
    ),
    project: fan(
      { x: -0.04, y: 0.02, rz: -10 },
      { x: p(-0.95, -0.3), y: -0.1, rz: -16 },
      p({ x: -1.52, y: -0.12, scale: 0.8, rz: -7 }, { x: -0.36, y: -0.66, scale: 0.46, rz: -6 }),
    ),
    laptop: up(0.812, p(-1.315, -0.26), p(0.42, -0.365), p(1, 0.72)),
    phone: up(0.824, p(-0.524, -0.465), p(0.42, 0.53), p(1, 0.78)),
    browser: up(0.836, p(0.173, 0.3), p(0.42, 0.163), p(1, 0.78)),
    home: up(0.848, p(1.244, 0.24), p(0.42, 0.886), p(1, 0.66)),
  };
}

/** The pose at `at`, or nothing while the sheet is out of the scene. */
export function poseAt(track: Track, at: number, ease: (t: number) => number): Pose | undefined {
  const first = track[0];
  const last = track.at(-1) ?? first;
  if (first.at > 0 && at <= first.at) return undefined;
  const next = track.find((k) => k.at > at);
  if (!next) return last;
  const from = track.findLast((k) => k.at <= at) ?? first;
  const t = from === next ? 0 : ease((at - from.at) / (next.at - from.at));
  const mix = (a: number, b: number) => a + (b - a) * t;
  return {
    x: mix(from.x, next.x),
    y: mix(from.y, next.y),
    scale: mix(from.scale, next.scale),
    rx: mix(from.rx, next.rx),
    ry: mix(from.ry, next.ry),
    rz: mix(from.rz, next.rz),
    dim: mix(from.dim, next.dim),
  };
}
