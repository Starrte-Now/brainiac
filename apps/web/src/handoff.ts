// "Your Claude" on a file's page (#231): the record's answer to what keeps each connection from a note's file
// (`handoff` in packages/base), turned into the steps the person sees for the connection they picked. Pure, so every
// state is tested without a browser; components/AgentAccess.tsx draws it.

/** How the person's agents can come to the file, as the record judges it (`AgentReach` in packages/base). */
export type Reach =
  | {
      readonly via: "text";
      readonly confirmed: boolean;
      readonly reading: "pending" | "failed" | "done";
      readonly pages: number;
      /** Handed out whole; else its text reaches agents only as search finds it. */
      readonly whole: boolean;
    }
  | {
      readonly via: "photo";
      readonly scan: boolean;
      readonly shared: boolean;
      readonly unreadable?: "type" | "size" | "pages";
      readonly reading?: "pending" | "failed";
    }
  | { readonly via: "none"; readonly why: "secret" | "unsupported" };

/** One of the person's connections, as the record lists it for the file. */
export interface Access {
  readonly id: string;
  readonly name: string;
  readonly connectedAt: number;
  readonly lastUsed: number | null;
  readonly sensitive: boolean;
  /** It can see the note and reach the file: without that, nothing of the file reaches it. */
  readonly sees: boolean;
  readonly selected?: boolean;
}

/** `GET /api/notes/<id>/handoff`. */
export interface HandoffView {
  readonly reach: Reach;
  readonly prompt?: string;
  readonly connections: ReadonlyArray<Access>;
}

/** One line of the checklist: done or waiting, and the one thing the person can do here, if any. */
export interface Step {
  readonly done: boolean;
  readonly title: string;
  readonly detail?: string;
  readonly action?: "grant" | "retry";
}

/** What else the sensitive scope shows a connection, the same words wherever it's asked for. */
export const SENSITIVE_EXAMPLES = "such as your grades, test scores and IDs";

const pages = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;

/** What the file itself still needs before an agent that reaches it gets anything of it. */
function fileSteps(reach: Reach): Array<Step> {
  switch (reach.via) {
    case "text": {
      const confirm: Array<Step> = reach.confirmed
        ? []
        : [
            {
              done: false,
              title: "Confirm what this file is",
              detail: "Then its text can reach your Claude.",
            },
          ];
      if (reach.reading === "pending")
        return [
          ...confirm,
          { done: false, title: "Reading its text", detail: "Brainiac is reading it. This takes a minute." },
        ];
      if (reach.reading === "failed")
        return [...confirm, { done: false, title: "Couldn't read it", action: "retry" }];
      if (!reach.confirmed)
        return [...confirm, { done: true, title: "Text read", detail: "The checks found nothing secret." }];
      if (reach.pages === 0)
        return [{ done: false, title: "No text in it", detail: "Tell your Claude what it says." }];
      return [
        reach.whole
          ? { done: true, title: "Text read", detail: pages(reach.pages) }
          : {
              done: true,
              title: "Text in search",
              detail: `${pages(reach.pages)}. Your Claude finds it by searching; the picture stays with you.`,
            },
      ];
    }
    case "photo": {
      const what = reach.scan ? "scan" : "photo";
      if (reach.unreadable !== undefined) {
        switch (reach.unreadable) {
          case "type":
            return [
              {
                done: false,
                title: "Models don't read this kind of picture",
                detail: "Tell your Claude what it shows, or upload it as a JPEG or PNG.",
              },
            ];
          case "size":
            return [
              {
                done: false,
                title: "Too large for a model",
                detail: "Tell your Claude what it shows, or upload a smaller copy.",
              },
            ];
          case "pages":
            return [
              {
                done: false,
                title: "No page images Brainiac can hand over",
                detail: "Tell your Claude what it shows, or upload its pages as JPEGs or PNGs.",
              },
            ];
          default: {
            const unknown: never = reach.unreadable;
            return unknown;
          }
        }
      }
      if (reach.reading === "pending")
        return [
          {
            done: false,
            title: "Checking its pages",
            detail: "Brainiac is reading it. This takes a minute.",
          },
        ];
      if (reach.reading === "failed") return [{ done: false, title: "Couldn't read it", action: "retry" }];
      return [
        reach.shared
          ? {
              done: true,
              title: `You let your Claude see this ${what}`,
              detail: "Background filing runs don't get it.",
            }
          : {
              done: false,
              title: `Let your Claude see this ${what}`,
              detail: `Turn on "Let your Claude see it" above.`,
            },
      ];
    }
    case "none":
      return [
        reach.why === "secret"
          ? {
              done: false,
              title: "Its text never reaches agents",
              detail: "It's a vault document. Tell your Claude what it needs from it.",
            }
          : {
              done: false,
              title: "Brainiac can't read this kind of file",
              detail: "Tell your Claude what it says, or upload it as a PDF.",
            },
      ];
    default: {
      const unknown: never = reach;
      return unknown;
    }
  }
}

/** Nothing of the file reaches any agent, whatever it may see: no grant is worth asking for. */
export const unreachable = (reach: Reach) =>
  reach.via === "none" ||
  (reach.via === "photo" && reach.unreadable !== undefined) ||
  (reach.via === "text" && reach.confirmed && reach.reading === "done" && reach.pages === 0);

/**
 * The checklist for one connection: whether it reaches the file (and the grant that would let it), then what the
 * file still needs. A grant is never offered for a file no agent can get anything of. With no connection picked (or
 * none at all), only what the file needs.
 */
export function stepsFor(reach: Reach, connection: Access | undefined): Array<Step> {
  if (connection === undefined || unreachable(reach)) return fileSteps(reach);
  if (connection.selected === false)
    return [
      {
        done: false,
        title: "Outside this connection’s selection",
        detail: "Include the document note in connection permissions first.",
      },
    ];
  const reaches: Step = connection.sees
    ? { done: true, title: "Can reach this file", detail: "Background filing runs don't." }
    : {
        done: false,
        title: "Can't see sensitive notes",
        detail: connection.selected
          ? "This also includes other sensitive notes in the selection."
          : `This file is sensitive. Letting it see sensitive notes also shows it others, ${SENSITIVE_EXAMPLES}.`,
        action: "grant",
      };
  return [reaches, ...fileSteps(reach)];
}

/**
 * Whether the page lists the person's connections: always for a file an agent could get, and for one no agent can
 * only while some connection sees sensitive notes, since the list is where that is stopped (a way out, not a way in).
 */
export const showsConnections = (view: HandoffView): boolean =>
  !unreachable(view.reach) || view.connections.some((c) => c.sensitive);

/** Whether the prompt is worth copying: every step done, so the agent it names gets the file. */
export const ready = (steps: ReadonlyArray<Step>, prompt: string | undefined): prompt is string =>
  prompt !== undefined && steps.every((step) => step.done);
