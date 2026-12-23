import type { TypeDraft } from "./growth.ts";
import { ulid } from "./ids.ts";
import { patch } from "./patch.ts";
import type { YamlValue } from "./patch.ts";
import { BUILT_IN_TYPES, setType } from "./schema.ts";

export const ROLES = ["owner", "editor", "viewer"] as const;
export type Role = (typeof ROLES)[number];
export const isRole = (value: unknown): value is Role => ROLES.some((role) => role === value);

/** What an address is for. A form names its purpose in its own words, so these stay few and plain. */
export const CONTACT_USES = [
  "general",
  "applications",
  "billing",
  "legal",
  "support",
  "press",
  "hiring",
  "security",
] as const;

const sources = { kind: "list" } as const;
const links = { kind: "mapping", example: "{site: https://acme.example}" } as const;

/**
 * A company record's own types, one folder each (ICM: one folder, one job). They sit in its manifest, over the built-in
 * types a person's record has, so `organize` can change them later as it changes any type.
 */
export const COMPANY_TYPES: Readonly<Record<string, TypeDraft>> = {
  Company: {
    held: true,
    folder: "company",
    headline: "{title} · {stage} · {country}",
    fields: {
      legal_name: { kind: "text", example: "Acme Robotics GmbH" },
      one_liner: { kind: "text", example: "Grippers that pick soft fruit without bruising it" },
      stage: { values: ["idea", "pre-seed", "seed", "series-a", "later", "bootstrapped"] },
      founded: { kind: "date", example: "2026-03" },
      country: { kind: "text", example: "Germany" },
      address: { kind: "text" },
      legal_form: { kind: "text", example: "GmbH" },
      registration: { kind: "text", example: "HRB 123456, Munich" },
      industry: { kind: "text" },
      team_size: { kind: "number", example: 4 },
      links,
      sources,
    },
  },
  Contact: {
    held: true,
    folder: "contacts",
    headline: "{title} · {email} · for {use_for}",
    key: ["email"],
    fields: {
      email: { kind: "text", required: true, example: "apply@acme.example" },
      use_for: { kind: "list", example: "[applications, general]" },
      phone: { kind: "text" },
    },
  },
  TeamMember: {
    held: true,
    folder: "team",
    headline: "{title} · {position} · {email}",
    key: ["email"],
    fields: {
      position: { kind: "text", example: "Co-founder, engineering" },
      email: { kind: "text", example: "nadia@acme.example" },
      founder: { kind: "boolean" },
      start: { kind: "date", example: "2026-03" },
      links,
      account: { kind: "text" },
      sources,
    },
  },
  // What agents are told to follow here, an owner's agent among them, so only an owner changes it.
  Settings: {
    owner: true,
    folder: "settings",
    key: ["kind"],
    fields: BUILT_IN_TYPES["Settings"]?.fields ?? {},
  },
  Goal: {
    held: true,
    owner: true,
    folder: "goals",
    headline: "{title} · {status} · by {due}",
    fields: {
      status: { values: ["active", "met", "dropped"], required: true },
      due: { kind: "date" },
      measure: { kind: "text", example: "3 pilot farms running" },
    },
  },
  Project: {
    held: true,
    folder: "projects",
    headline: "{title} · {status} · {summary}",
    fields: {
      summary: { kind: "text", example: "Pick soft fruit without bruising it" },
      status: { values: ["active", "paused", "done"], required: true },
      lead: { kind: "relation", example: "../team/nadia-karim.md" },
      goal: { kind: "relation", example: "../goals/three-pilots.md" },
      due: { kind: "date" },
      links,
      sources,
    },
  },
  Metric: {
    held: true,
    folder: "metrics",
    headline: "{title} · {value} {unit} · {as_of}",
    key: ["title", "as_of"],
    fields: {
      value: { kind: "number", required: true, example: 3 },
      unit: { kind: "text", example: "paying farms" },
      as_of: { kind: "date", required: true },
      sources,
    },
  },
  Funding: {
    held: true,
    folder: "finance",
    headline: "{title} · {amount} · {status} · {date}",
    fields: {
      amount: { kind: "text", example: "EUR 250,000" },
      status: { values: ["planned", "raising", "closed"], required: true },
      date: { kind: "date" },
      investors: { kind: "list" },
      sources,
    },
  },
  FormAnswer: {
    folder: "answers",
    headline: "{title}",
    key: ["question"],
    fields: {
      question: { kind: "text", required: true, example: "What does your company do?" },
      used_in: { kind: "list" },
      sources,
    },
  },
  Application: {
    folder: "applications",
    headline: "{title} · {status} · deadline {deadline}",
    fields: {
      kind: {
        values: ["accelerator", "grant", "investor", "competition", "vendor", "government", "other"],
        required: true,
      },
      deadline: { kind: "date" },
      portal: { kind: "text", example: "https://apply.example.org" },
      status: { values: ["researching", "preparing", "submitted", "interview", "decision"], required: true },
      email: { kind: "text", example: "apply@acme.example" },
      requirements: { kind: "requirements" },
      packet: { kind: "list" },
    },
  },
};

export const companyManifest = (): string =>
  Object.entries(COMPANY_TYPES).reduce(
    (yaml, [name, spec]) => setType(yaml, name, { ...spec, version: 1 }),
    "",
  );

/** The entry file: where everything lives and where to go for a task. It routes and holds no facts. */
const ENTRY = `Where each fact lives. One folder, one kind of thing, one home per fact: link to a note, never copy its value.

| Folder | Holds | Check before saving |
| --- | --- | --- |
| company/ | The profile: names, stage, registration, address | A document or an owner says so |
| contacts/ | The company's shared addresses and what each is for | Someone reads that inbox |
| team/ | One note per person: position and work email | The person says so |
| goals/ | What the company is trying to reach | An owner accepts it |
| projects/ | One note per project: what for, who leads, where it stands | Its lead would agree |
| metrics/ | One note per number and date. A new date is a new note | It has a date and a source |
| finance/ | Funding and money. Owners only | An owner says so |
| answers/ | Form answers worth using again, one question each | Every claim is in another note |
| applications/ | One folder per form or program | Deadline and status are set |
| settings/ | How agents work here, this note included | An owner accepts it |
| documents/ | Registration papers, contracts, decks | Its facts match the notes |

Tasks:

- Fill a form: draft {kind: form, page}. It gives the facts and which email to use.
- Check a document: get it, compare each value with its note, and propose what differs. Say which side is newer.
- Something changed: update its one note. Don't write it anywhere else.
`;

export const newNote = (fields: Readonly<Record<string, YamlValue>>, body = ""): string =>
  patch(
    `---\nid: ${ulid()}\n---\n${body}`,
    Object.entries(fields).map(([key, value]) => ({ op: "set", path: [key], value })),
  );

export interface StartingNote {
  readonly path: string;
  readonly raw: string;
}

export const PROFILE_PATH = "company/profile.md";

export const companyNotes = (name: string): ReadonlyArray<StartingNote> => [
  { path: PROFILE_PATH, raw: newNote({ type: "Company", title: name }) },
  {
    path: "settings/agents.md",
    raw: newNote({ type: "Settings", kind: "agents", title: "Where things live" }, `\n${ENTRY}`),
  },
];

/** What a member says about themselves. What is left out stays as it is, and `null` clears it. */
export interface MemberDetails {
  readonly name?: string;
  readonly email?: string | null;
  readonly position?: string | null;
}

export const memberNote = (
  { name, email, position }: MemberDetails & { readonly name: string },
  account: string,
): string =>
  newNote({
    type: "TeamMember",
    title: name,
    ...(position && { position }),
    ...(email && { email }),
    account,
  });
