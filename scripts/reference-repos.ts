// Libraries agents read as source in `.repos/`. `ref` is the branch or tag to clone; when `versionOf`
// names a dependency we pin, `tag` turns that version into the library's tag so the source matches.
export interface ReferenceRepo {
  id: string;
  url: string;
  ref: string;
  versionOf?: string;
  tag?: (version: string) => string;
}

export const referenceRepos: Array<ReferenceRepo> = [
  {
    id: "effect",
    url: "https://github.com/Effect-TS/effect.git",
    ref: "main",
    versionOf: "effect",
    tag: (v) => `effect@${v}`,
  },
  {
    id: "alchemy",
    url: "https://github.com/alchemy-run/alchemy.git",
    ref: "main",
    versionOf: "alchemy",
    tag: (v) => `v${v}`,
  },
  { id: "clerk", url: "https://github.com/clerk/javascript.git", ref: "main" },
  { id: "t3code", url: "https://github.com/pingdotgg/t3code.git", ref: "main" },
];
