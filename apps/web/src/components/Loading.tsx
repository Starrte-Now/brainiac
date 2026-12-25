import { useLayoutEffect } from "react";
import { Skeleton } from "skullet/react";

import { still } from "../motion.ts";

const SAMPLE = [
  ["Application", ["Graduate application, autumn intake"]],
  ["Education", ["Bachelor of Science, Example University", "Higher secondary certificate"]],
  ["Test scores", ["English test, academic module", "Graduate admissions test"]],
] as const;

/** What takes a skeleton's place is simply there: brought in as a page, it would blink out and in again (motion.css). */
function useGivesWay() {
  useLayoutEffect(() => () => still(document.querySelector<HTMLElement>(".main")), []);
}

/** A page on its way, whichever it is. The same one from the first paint until there is something to show. */
export function PageLoading({ label = "Loading" }: { readonly label?: string }) {
  useGivesWay();
  return (
    <section className="overview page-loading">
      <Skeleton loading label={label}>
        <header className="record-head">
          <h1>Your data</h1>
        </header>
        {SAMPLE.map(([kind, lines]) => (
          <section key={kind} className="group">
            <h2>{kind}</h2>
            <ul>
              {lines.map((line) => (
                <li key={line} className="item">
                  <span className="headline">{line}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </Skeleton>
    </section>
  );
}

/** What a page lists, on its way, under a heading that is already there. */
export function ListLoading({ label }: { readonly label: string }) {
  useGivesWay();
  return (
    <div className="page-loading">
      <Skeleton loading label={label}>
        <ul>
          {SAMPLE.flatMap(([, lines]) => lines).map((line) => (
            <li key={line} className="item">
              <span className="headline">{line}</span>
            </li>
          ))}
        </ul>
      </Skeleton>
    </div>
  );
}
