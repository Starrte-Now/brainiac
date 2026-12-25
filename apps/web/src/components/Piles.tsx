import type { SyncClient } from "@kipi/sync";
import { useState } from "react";

import { pilesOf } from "../piles.ts";
import type { GatherBy, Pile } from "../piles.ts";
import type { Shelved } from "../shelf.ts";
import { FileSheet, Page } from "./FileSheet.tsx";

const GATHERS = [
  ["kind", "Kind"],
  ["month", "Month"],
  ["use", "What it's for"],
] as const satisfies ReadonlyArray<readonly [GatherBy, string]>;

const ON_TOP = 4;
/** Past this many, an opened pile's pages just appear: measuring hundreds of them would hold up the press. */
const TRAVELLERS = 24;

function Closed({
  pile,
  over,
  onOpen,
}: {
  readonly pile: Pile;
  /** Whether a page is being held over it. */
  readonly over: boolean;
  readonly onOpen: () => void;
}) {
  return (
    <li className="pile" data-pile={pile.key} data-over={over || undefined}>
      <button type="button" className="pile-open" data-line aria-expanded={false} onClick={onOpen}>
        <span className="pile-pages" aria-hidden>
          {pile.files.slice(-ON_TOP).map((shelved) => (
            <Page key={shelved.file.sha256} shelved={shelved} />
          ))}
        </span>
        <strong>{pile.label}</strong>
        <small>{pile.files.length === 1 ? "1 file" : `${pile.files.length} files`}</small>
      </button>
    </li>
  );
}

function Open({ pile, onClose }: { readonly pile: Pile; readonly onClose: () => void }) {
  const newest = pile.files.toReversed();
  return (
    <li className="pile-spread" data-pile={pile.key}>
      <header>
        <h2>{pile.label}</h2>
        <button type="button" aria-expanded onClick={onClose}>
          Close
        </button>
      </header>
      <ul className="shelf">
        {newest.map((shelved, i) => (
          <FileSheet key={shelved.file.sha256} shelved={shelved} travels={i < TRAVELLERS} />
        ))}
      </ul>
    </li>
  );
}

/** Every sorted file, in piles of their own pages. Pressing one spreads it out where it lies. */
export function Piles({
  files,
  client,
  by,
  over,
  onGather,
}: {
  readonly files: ReadonlyArray<Shelved>;
  readonly client: SyncClient | undefined;
  readonly by: GatherBy;
  readonly over: string | undefined;
  readonly onGather: (by: GatherBy) => void;
}) {
  const [open, setOpen] = useState<string>();
  if (files.length === 0) return null;
  const piles = pilesOf(files, by, client);
  return (
    <section aria-label="Your piles">
      <div className="gather" role="group" aria-label="Gather by">
        <span aria-hidden>Gather by</span>
        {GATHERS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            className="ghost"
            aria-pressed={by === value}
            onClick={() => {
              setOpen(undefined);
              onGather(value);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <ul className="piles">
        {piles.map((pile) =>
          open === pile.key ? (
            <Open key={pile.key} pile={pile} onClose={() => setOpen(undefined)} />
          ) : (
            <Closed key={pile.key} pile={pile} over={over === pile.key} onOpen={() => setOpen(pile.key)} />
          ),
        )}
      </ul>
    </section>
  );
}
