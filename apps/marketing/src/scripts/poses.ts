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

/** The five documents that start in the pile, back to front. */
export const PILE = ["paper", "offer", "passport", "transcript", "ielts"] as const;
/** The three places a checked number goes, left to right. */
export const OUTS = ["cv", "form", "letter"] as const;
export type Sheet = (typeof PILE)[number] | (typeof OUTS)[number];

/** Each sheet's path through the story. A phone gets the same moves in a narrower frame. */
export function tracks(wide: boolean): Record<Sheet, Track> {
  const w = wide ? 1 : 0.62;
  const out = wide ? 0.94 : 0.62;
  const close = { y: -0.52, scale: wide ? 1.75 : 1.26 };
  const aside = wide ? { x: -0.72, ry: 16, dim: 0.35 } : { y: -0.16, scale: 0.8, dim: 0.6 };
  return {
    transcript: [
      key(0, { x: 0.05, y: 0.02, scale: 1.02, rx: 58, rz: -12 }),
      key(0.09, { x: 0.02, rx: 44, rz: -5 }),
      key(0.2, { scale: 1.02 }),
      key(0.29, close),
      key(0.42, close),
      key(0.52, aside),
      key(0.6, wide ? { x: -0.74, ry: 18, dim: 0.4 } : { y: -0.18, scale: 0.8, dim: 0.66 }),
      key(0.7, { ...(wide ? { x: -3.2 } : { y: -2.4 }), scale: 0.9, ry: 40, rz: -8, dim: 0.8 }),
    ],
    ielts: [
      key(0, { x: -0.12, y: -0.05, rx: 58, rz: 14 }),
      key(0.09, { x: -0.7 * w, y: -0.15, rx: 48, rz: 30, dim: 0.1 }),
      key(0.2, { x: -1.5 * w, y: -0.28, scale: 0.9, rx: 24, ry: 16, rz: 20, dim: 0.62 }),
      key(0.29, { x: -2.9 * w, y: -0.5, scale: 0.9, rx: 10, ry: 20, rz: 26, dim: 0.9 }),
    ],
    passport: [
      key(0, { x: 0.32, y: 0.1, rx: 58, rz: -34, dim: 0.05 }),
      key(0.09, { x: 0.85 * w, y: 0.16, rx: 48, rz: -42, dim: 0.12 }),
      key(0.2, { x: 1.42 * w, y: 0.42, scale: 0.95, rx: 22, ry: -14, rz: -24, dim: 0.55 }),
      key(0.29, { x: 2.9 * w, y: 0.8, scale: 0.95, rx: 10, ry: -20, rz: -30, dim: 0.9 }),
    ],
    offer: [
      key(0, { x: -0.3, y: 0.12, rx: 58, rz: 32, dim: 0.12 }),
      key(0.09, { x: -0.9 * w, y: 0.34, rx: 50, rz: 44, dim: 0.25 }),
      key(0.2, { x: -1.1 * w, y: 0.86, scale: 0.9, rx: 34, ry: 10, rz: 34, dim: 0.7 }),
      key(0.29, { x: -2.4 * w, y: 1.5, scale: 0.9, rx: 20, ry: 10, rz: 40, dim: 0.92 }),
    ],
    paper: [
      key(0, { x: 0.22, y: -0.1, rx: 58, rz: 40, dim: 0.16 }),
      key(0.09, { x: 0.95 * w, y: -0.36, rx: 50, rz: 50, dim: 0.3 }),
      key(0.2, { x: 1.24 * w, y: -0.62, scale: 0.85, rx: 34, ry: -12, rz: 26, dim: 0.72 }),
      key(0.29, { x: 2.5 * w, y: -1.2, scale: 0.85, rx: 20, ry: -12, rz: 34, dim: 0.92 }),
    ],
    cv: [
      key(0.6, { x: wide ? -1.15 : -0.5, y: 2.6, rx: 30, rz: -14 }),
      key(0.74, { x: wide ? -1.08 : -0.33, y: wide ? 0.03 : 0.1, scale: out, rz: -4 }),
      key(1, { x: wide ? -1.1 : -0.34, y: wide ? 0 : 0.08, scale: out, rz: -5 }),
    ],
    form: [
      key(0.62, { y: 2.6, rx: 30, rz: 6 }),
      key(0.77, { y: wide ? -0.02 : -0.34, scale: wide ? 1 : 0.62, rz: 0.6 }),
      key(1, { y: wide ? -0.04 : -0.36, scale: wide ? 1 : 0.62, rz: 0.4 }),
    ],
    letter: [
      key(0.64, { x: wide ? 1.15 : 0.5, y: 2.6, rx: 30, rz: 16 }),
      key(0.8, { x: wide ? 1.08 : 0.34, y: wide ? 0.03 : 0.2, scale: out, rz: 4 }),
      key(1, { x: wide ? 1.1 : 0.35, y: wide ? 0 : 0.18, scale: out, rz: 5 }),
    ],
  };
}

/** The pose at `at`, or nothing while the sheet is out of the scene. */
export function poseAt(track: Track, at: number, ease: (t: number) => number): Pose | undefined {
  const first = track[0];
  const last = track.at(-1) ?? first;
  if ((first.at > 0 && at <= first.at) || (last.at < 1 && at >= last.at)) return undefined;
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
