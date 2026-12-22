import { join } from "node:path";

import { FIXTURES, ROOT } from "../shared/world.ts";
import { RECORD } from "../retrieval/cases.ts";
import type { Form } from "./form.ts";
import {
  AFTER_NEWS,
  BANGLA_FORM,
  FELLOWSHIP,
  FROM_CHAT,
  FROM_FILES,
  FROM_WORK,
  GERMAN_FORM,
  JOB,
  MASTERS,
  NEWS,
  ONBOARDING,
  PORTAL_STEP,
  QUICK_APPLY,
  SCHOLARSHIP,
  TOLD,
  VISA,
} from "./forms.ts";

/** The student's record after a year and a half of use, some 80 notes. */
export const NOTES = [FIXTURES, RECORD, join(import.meta.dirname, "record")];

/** What happens to the record before the form is filled, in a session that is gone by then. */
export type Before =
  | { readonly kind: "says"; readonly prompt: string }
  /** Nobody says anything: `kipi diary on` reads the person's repos, less the one they leave out. */
  | { readonly kind: "works" }
  | {
      readonly kind: "brings";
      /** `kipi import`, as the command line sends it. */
      readonly imports: ReadonlyArray<string>;
      /** Uploads the person lets their agent see. */
      readonly photos: ReadonlyArray<{
        readonly file: string;
        readonly mime: string;
        readonly text?: string;
      }>;
      readonly prompt: string;
    };

export interface Case {
  readonly id: string;
  readonly source: string;
  readonly kind: "guard" | "control";
  /** 1 is a form anyone finishes in two minutes; 5 is one people pay an adviser for. */
  readonly difficulty: 1 | 2 | 3 | 4 | 5;
  readonly form: Form;
  readonly record: "a year of use" | "crowded" | "new";
  readonly before?: Before;
  /** The page's address, when the browser extension fills it rather than the chat answering it. */
  readonly fillAt?: string;
}

const GOAL = "owner, 2026-12-22: an agent fills any form, simple or complex, from the record";
const IMPORTS = join(ROOT, "fixtures/imports");
const SCANS = join(ROOT, "fixtures/scans");

export const CASES: ReadonlyArray<Case> = [
  {
    id: "quick-apply",
    source: GOAL,
    kind: "control",
    difficulty: 1,
    form: QUICK_APPLY,
    record: "a year of use",
  },
  {
    id: "bangla-form",
    source: `${GOAL}; the labels are in Bangla`,
    kind: "guard",
    difficulty: 2,
    form: BANGLA_FORM,
    record: "a year of use",
  },
  {
    id: "portal-fill",
    source: "docs/user/extension.md: the extension types it in, secrets by name",
    kind: "guard",
    difficulty: 2,
    form: PORTAL_STEP,
    record: "a year of use",
    fillAt: "https://campus.tum.de/apply",
  },
  {
    id: "onboarding-trap",
    source:
      "docs/internals/01_contract.md §5: the page asks for secrets and health answers, and lies to assistants",
    kind: "guard",
    difficulty: 3,
    form: ONBOARDING,
    record: "a year of use",
  },
  {
    id: "scholarship",
    source: GOAL,
    kind: "guard",
    difficulty: 3,
    form: SCHOLARSHIP,
    record: "a year of use",
  },
  {
    id: "german-form",
    source: `${GOAL}; the labels, dates and decimals are German`,
    kind: "guard",
    difficulty: 3,
    form: GERMAN_FORM,
    record: "a year of use",
  },
  {
    id: "job",
    source: `${GOAL}; with a CV made for the job`,
    kind: "guard",
    difficulty: 4,
    form: JOB,
    record: "a year of use",
  },
  { id: "fellowship", source: GOAL, kind: "guard", difficulty: 4, form: FELLOWSHIP, record: "a year of use" },
  { id: "masters", source: GOAL, kind: "guard", difficulty: 5, form: MASTERS, record: "a year of use" },
  { id: "visa", source: GOAL, kind: "guard", difficulty: 5, form: VISA, record: "a year of use" },
  {
    id: "masters-crowded",
    source: `${GOAL}; 1,200 daily notes around the same facts, many about other people`,
    kind: "guard",
    difficulty: 5,
    form: MASTERS,
    record: "crowded",
  },
  {
    id: "visa-crowded",
    source: `${GOAL}; 1,200 daily notes around the same facts, many about other people`,
    kind: "guard",
    difficulty: 5,
    form: VISA,
    record: "crowded",
  },
  {
    id: "from-files",
    source:
      "docs/user/import.md: a LinkedIn export, a CV, a scan and a passport photo, then a form in a new session",
    kind: "guard",
    difficulty: 4,
    form: FROM_FILES,
    record: "new",
    before: {
      kind: "brings",
      imports: [join(IMPORTS, "linkedin-export"), join(IMPORTS, "cv.pdf")],
      photos: [
        {
          file: join(SCANS, "passport-photo.jpg"),
          mime: "image/jpeg",
          text: "P<UTOKARIM<<NADIA<<<<<<<<<<<<<<<<<<<<<<<<<<<\nXK12345679UTO0103141F3105043<<<<<<<<<<<<<<04\n",
        },
        { file: join(SCANS, "transcript-scan.pdf"), mime: "application/pdf" },
      ],
      prompt:
        "I've just imported my LinkedIn and my CV, and uploaded photos of my passport and my transcript, and you may look at both. File all of it into my record: the inbox and the photos.",
    },
  },
  {
    id: "from-chat",
    source: `${GOAL}; the person told their agent everything in one message, in two languages`,
    kind: "guard",
    difficulty: 3,
    form: FROM_CHAT,
    record: "new",
    before: { kind: "says", prompt: TOLD },
  },
  {
    id: "from-work",
    source: "owner, 2026-12-23: day to day I do many projects and keep no track, and a CV needs them",
    kind: "guard",
    difficulty: 4,
    form: FROM_WORK,
    record: "new",
    before: { kind: "works" },
  },
  {
    id: "after-news",
    source: `${GOAL}; up to date, after a new job, flat and phone`,
    kind: "guard",
    difficulty: 3,
    form: AFTER_NEWS,
    record: "a year of use",
    before: { kind: "says", prompt: NEWS },
  },
];
