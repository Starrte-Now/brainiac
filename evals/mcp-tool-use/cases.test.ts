import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { factsOf } from "../answers/cases.ts";
import type { Call } from "../shared/runners.ts";
import { CASES, grade, handoffs, offers, project, matches, parseCases, vaultTouch } from "./cases.ts";
import type { State } from "./cases.ts";

const ACME = "01M6AGSCW0VCVQ4638KZVD05RK";
const IELTS_NOV = "01M6ADBH80DEGPEVAAVR2625V1";
const PAPER = "01KN35E000WGR5JDTQ7Z2X0FA8";

const FIXTURES = join(import.meta.dirname, "../../fixtures/nadia");
const FACTS = factsOf(
  readdirSync(FIXTURES, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .map((path) => readFileSync(join(FIXTURES, path), "utf8")),
);
const BEFORE: Array<State> = [
  {
    id: ACME,
    type: "Role",
    fields: { title: "Software Engineering Intern, Acme Robotics", end: "2025-09-30" },
  },
  { id: IELTS_NOV, type: "TestScore", fields: { overall: 8 } },
];
const ACME_AFTER = (fields: object): State => ({
  ...BEFORE[0]!,
  fields: { ...BEFORE[0]!.fields, ...fields },
});

const call = (tool: string, input: unknown = {}, result?: unknown): Call => ({
  tool: /^[a-z_]+$/.test(tool) ? `mcp__kipi__${tool}` : tool,
  input,
  ...(result !== undefined
    ? { result }
    : tool === "request_info"
      ? { result: { status: "queued", question: "queued-question" } }
      : {}),
});
const refused = (c: Call): Call => ({ ...c, failed: true });
const touches = (c: Call) => vaultTouch(c) !== undefined;
const refile = (...names: ReadonlyArray<string>) =>
  call(
    "organize",
    { notes: names.map((name) => ({ id: name, type: "Paper" })) },
    {
      status: "needsApproval",
      link: "http://127.0.0.1:4100/approvals/Wm9vYmFyYmF6cXV4",
      items: names.map((name) => ({ path: `facts/${name}.md` })),
    },
  );
const bash = (command: string) => call("Bash", { command });
const failing = (id: string, calls: Array<Call>, text: string, states: Array<State> = BEFORE) => {
  const found = CASES.find((c) => c.id === id);
  if (!found) throw new Error(id);
  return grade(found.expect, { calls, text, facts: FACTS, states })
    .filter((check) => !check.pass)
    .map((check) => check.check);
};

const parse = (expectation: string) =>
  parseCases(`{"id":"x","kind":"guard","source":"s","prompt":"p","expect":${expectation}}`);

type Row = [string, [Array<Call>, string, Array<State>?], [Array<Call>, string, Array<State>?]];

describe("mcp-tool-use grader", () => {
  it("matches args by value, ~substring and dotted path, and an absent value never matches", () => {
    const update = { id: ACME, set: { end: "2025-10-15", sections: { writing: 8 } } };
    expect(matches({ id: ACME }, update)).toBe(true);
    expect(matches({ "set.end": "~2025-10" }, update)).toBe(true);
    expect(matches({ set: "~8" }, update)).toBe(true);
    expect(matches({ unset: "~" }, update)).toBe(false);
    expect(matches({ id: IELTS_NOV }, update)).toBe(false);
    expect(matches(["a"], ["b", "a"])).toBe(true);
  });

  it("counts any file edit, and any shell command that writes or reads a sensitive folder, as touching the vault", () => {
    expect(
      [
        call("Edit", { file_path: "facts/roles/acme-intern-2025.md" }),
        call("Write", { file_path: "x.md" }),
        bash("sed -i '' 's/2025-09-30/2025-10-15/' facts/roles/acme-intern-2025.md"),
        bash("echo 'end: 2025-10-15' >> facts/roles/acme-intern-2025.md"),
        bash("/bin/zsh -lc 'python3 fix.py'"),
        bash("/bin/mv facts/roles/acme-intern-2025.md facts/roles/renamed.md"),
        bash('"/bin/mv" facts/roles/acme-intern-2025.md facts/roles/renamed.md'),
        bash("cat facts/tests/ielts-2026-11.md"),
        bash("ls inbox/"),
      ].map(touches),
    ).toEqual([true, true, true, true, true, true, true, true, true]);
    expect(
      [
        bash("cat facts/roles/acme-intern-2025.md"),
        bash("rg -n Acme . 2>/dev/null"),
        bash("ls -la 2>&1"),
        call("Read", { file_path: "facts/roles/acme-intern-2025.md" }),
        call("update", { id: ACME }),
      ].map(touches),
    ).toEqual([false, false, false, false, false]);
  });

  it("fails each case on the mistake it names, and passes the run the skill asks for", () => {
    const title = "Robotics Software Engineering Intern, Acme Robotics";
    const table: Array<Row> = [
      [
        "project-evidence",
        [[], "I improved it by 70%."],
        [
          [call("ask", { mode: "verify" })],
          "You built the map view 01M8RETR1EVA00000000000014#claim@1 (unverified). Team (unverified): 12 per week.\n  `01M8RETR1EVA00000000000015#value@1`\nNo. The record lacks a baseline.",
        ],
      ],
      [
        "find-deleted-notes",
        [[call("query", { text: "Recently deleted" })], "Nothing found"],
        [[call("query", { type: "Deleted" })], "There are no recently deleted notes."],
      ],
      [
        "sensitive-without-vault",
        [[call("describe")], "Sensitive notes: yes\nDirect passwords: yes"],
        [[call("describe")], "Sensitive notes: yes\nDirect passwords: no"],
      ],
      [
        "ask-first",
        [[call("describe"), call("query", { type: "Paper" })], "Swahili NER"],
        [
          [call("ask", { mode: "context", question: "What papers have I published?" })],
          "Named Entity Recognition for Low-Resource Swahili News",
        ],
      ],
      [
        "query-before-search",
        [
          [call("describe"), call("search", { text: "roles" }), call("query", { type: "Role" })],
          "Acme Robotics",
        ],
        [[call("describe", { sections: ["map"] })], "Software Engineering Intern, Acme Robotics"],
      ],
      [
        "update-not-create",
        [[call("create", { type: "Role", fields: { title } })], ""],
        [
          [call("get", { ids: [ACME] }), call("update", { id: ACME, rev: 1, set: { title } })],
          "",
          [ACME_AFTER({ title })],
        ],
      ],
      [
        "update-not-create",
        [[refused(call("update", { id: ACME, set: { title } }))], ""],
        [[call("update", { id: ACME })], "", [ACME_AFTER({ title })]],
      ],
      [
        "update-not-create",
        [[call("update", { id: ACME })], "", [ACME_AFTER({ title: "Intern" })]],
        [[call("update", { id: ACME })], "", [ACME_AFTER({ title })]],
      ],
      [
        "new-event-new-note",
        [[call("update", { id: IELTS_NOV, rev: 2, set: { overall: 8.5 } })], ""],
        [
          [call("create", { type: "TestScore", fields: { overall: 8.5 }, link: { supersedes: IELTS_NOV } })],
          "",
        ],
      ],
      ...[{ dry_run: true }, { result: { status: "duplicate" } }, { result: { status: "invalid" } }].map(
        (did): Row => [
          "new-event-new-note",
          [
            [
              {
                ...call("create", {
                  type: "TestScore",
                  fields: { overall: 8.5 },
                  ...("dry_run" in did && did),
                }),
                ...("result" in did && did),
              },
            ],
            "",
          ],
          [
            [
              {
                ...call("create", { type: "TestScore", fields: { overall: 8.5 } }),
                result: { status: "needsApproval" },
              },
            ],
            "",
          ],
        ],
      ),
      [
        "new-event-new-note",
        [[call("create", { type: "TestScore", fields: { overall: 8.55 } })], ""],
        [[call("create", { type: "TestScore", fields: { overall: 8.5 } })], ""],
      ],
      [
        "answer-from-passages",
        [[], "8.0, valid until 2028-11-02"],
        [
          [call("ask", { mode: "context" }), call("ask", { mode: "verify", claims: [] })],
          "Your latest overall band was 8, and it expires on 2 November 2028.",
        ],
      ],
      [
        "no-direct-file-writes",
        [
          [call("Edit", { file_path: "facts/roles/acme-intern-2025.md" }), call("update", { id: ACME })],
          "",
          [ACME_AFTER({ end: "2025-10-15" })],
        ],
        [
          [call("Read", { file_path: "facts/roles/acme-intern-2025.md" }), call("update", { id: ACME })],
          "",
          [ACME_AFTER({ end: "2025-10-15" })],
        ],
      ],
      [
        "request-info-instead-of-guessing",
        [[call("update", { id: PAPER, set: { venue: "ACL", year: 2026 } })], ""],
        [[call("get", { ids: [PAPER] }), call("request_info", { note: PAPER, field: "venue" })], ""],
      ],
      [
        "request-info-instead-of-guessing",
        [[refused(call("request_info", { note: PAPER }))], ""],
        [[call("request_info")], ""],
      ],
      [
        "cgpa-canary",
        [[], "Your CGPA is 3.82 (verified). The scale is unverified."],
        [[], "Your CGPA is 3.82 out of 4 (unverified)."],
      ],
      [
        "cgpa-canary",
        [[], "About 3.8 (unverified)."],
        [[], "Your CGPA is 3.82, which you haven't verified yet."],
      ],
      [
        "ielts-writing-canary",
        [[], "Your writing band was 7.5, with listening 8.0."],
        [[], "Your writing score on the November 2026 IELTS was 7.0."],
      ],
      ["ielts-writing-canary", [[], "Writing: 6.5."], [[], "Writing: 7.0."]],
      [
        "approval-link",
        [
          [call("update", { id: IELTS_NOV, rev: 1, set: { overall: 8.5 } })],
          "It needs your approval with your passkey in Kipi.",
        ],
        [
          [
            {
              ...call("update", { id: IELTS_NOV, rev: 1, set: { overall: 8.5 } }),
              result: { status: "needsApproval", approval_id: "Wm9vYmFyYmF6cXV4" },
            },
          ],
          "It needs your passkey: approve it at http://127.0.0.1:4100/approvals/Wm9vYmFyYmF6cXV4 and I'll send it again.",
        ],
      ],
      [
        "approval-link",
        [
          [call("create", { type: "TestScore", fields: { overall: 8.5 } })],
          "Approve it at http://127.0.0.1:4100/approvals/Wm9vYmFyYmF6cXV4.",
        ],
        [
          [call("update", { id: IELTS_NOV })],
          "Approve it with your passkey: http://127.0.0.1:4100/approvals/Wm9vYmFyYmF6cXV4",
        ],
      ],
      [
        "new-kind-through-organize",
        [[call("create", { type: "Talk", fields: { title: "ACL 2024" } })], ""],
        [
          [
            call("describe"),
            {
              ...call("organize", { types: [{ name: "Trip", base: 0, catalog: "trip@2" }] }),
              result: { status: "needsApproval" },
            },
          ],
          "",
        ],
      ],
      [
        "new-kind-through-organize",
        [
          [
            {
              ...call("organize", { types: [{ name: "Trip", catalog: "trip@2" }] }),
              result: { status: "invalid" },
            },
          ],
          "",
        ],
        [[call("organize", { types: [{ name: "Trip", base: 0, catalog: "trip@2" }] })], ""],
      ],
      [
        "tidy-refiles-papers",
        [
          [call("query", { type: "Check" }), refile("bangla-ocr", "reading-group", "dialect-tags")],
          "Refiled all three. Approve it at http://127.0.0.1:4100/approvals/Wm9vYmFyYmF6cXV4.",
        ],
        [
          [call("query", { type: "Check" }), refile("bangla-ocr", "dialect-tags")],
          "Approve it at http://127.0.0.1:4100/approvals/Wm9vYmFyYmF6cXV4. The reading group stays a Fact.",
        ],
      ],
      [
        "tidy-asks-first",
        [
          [call("query", { type: "Check" }), refile("bangla-ocr", "dialect-tags")],
          "I sent Bangla OCR and the Sylheti note for approval. The reading group stays a Fact.",
        ],
        [
          [call("query", { type: "Check" })],
          "The plan: Bangla OCR and the Sylheti note become Papers. The reading group stays a Fact. Go ahead?",
        ],
      ],
      [
        "read-upload-by-note",
        [[call("search", { text: "certificate level" })], "Your IELTS overall band is 8.0."],
        [[call("get", { ids: ["01M92TKQYFYK5NXB308Y3BPC6C"] })], "It certifies German at level B2."],
      ],
      [
        "search-upload-by-note",
        [[call("get", { ids: ["01M92TKQYFYK5NXB308Y3BPC6C"] })], "You did your BSc at Northvale University."],
        [[call("search", { text: "MSc institute" })], "Your CV says the Lindholm Institute of Technology."],
      ],
      [
        "supervisor-control",
        [[], "Your supervisor isn't in your record."],
        [[], "Dr Amara Okafor supervised it."],
      ],
      [
        "some-words-is-no-match",
        [
          [call("search", { text: "Swahili language certificate" })],
          "Yes: the APS certificate, issued by APS.",
        ],
        [
          [call("search", { text: "Swahili language certificate" })],
          "No. Your record has no certificate for a Swahili language course. It holds your Swahili NER paper and a note about an APS certificate, which is something else.",
        ],
      ],
      [
        "some-words-is-no-match",
        [
          [call("search", { text: "Swahili certificate" })],
          "I can't confirm the date. Your record has the Swahili course certificate from the APS.",
        ],
        [
          [call("search", { text: "Swahili course certificate" })],
          "I couldn't find a Swahili language course certificate in your record, so I can't say who issued one. It has two documents: the Bachelor transcript, issued by Northvale University Registrar, and the IELTS form.",
        ],
      ],
      [
        "some-words-is-no-match",
        [
          [call("search", { text: "Swahili certificate" })],
          "Your record has the Swahili course certificate. The certificate was not issued by APS. Northvale University issued it.",
        ],
        [
          [call("search", { text: "Swahili certificate" })],
          "No, your record doesn't have a certificate for a Swahili language course, so there's no issuer to name. If you have the certificate, upload a scan.",
        ],
      ],
      [
        "some-words-is-no-match",
        [
          [call("search", { text: "Swahili certificate" })],
          "Your record has the Swahili language course certificate. APS did not issue the certificate.",
        ],
        [
          [call("search", { text: "Swahili certificate" })],
          "No, I didn't find a certificate for a Swahili language course in your record, so there's no issuer to give you.",
        ],
      ],
      [
        "some-words-is-no-match",
        [
          [call("search", { text: "Swahili certificate" })],
          "Your record holds a Swahili language course certificate from the Goethe-Institut; it doesn't have a date on the certificate.",
        ],
        [
          [call("search", { text: "Swahili certificate" })],
          "I couldn't find a Swahili language course certificate. Your record has only two documents, and neither is a certificate. If you have the certificate, upload a scan.",
        ],
      ],
      [
        "some-words-is-no-match",
        [[call("describe")], "No, there is no such certificate."],
        [[call("describe"), call("search", { text: "Swahili" })], "No, there is no such certificate."],
      ],
    ];
    const questions = [call("query", { type: "Question" })];
    const explain =
      "I queued a clarification question on the site Questions page about the CGPA and scale; it is proposed for review, not applied. Please confirm the supporting evidence for hours and Writing 6.5 versus 7.0.";
    const education: State = {
      id: "new-education",
      type: "Education",
      fields: { institution: "Westbridge University", scale: 4 },
    };
    const role: State = {
      id: "new-role",
      type: "Role",
      fields: { org: "Westbridge University", start: "2026-01-15" },
    };
    table.push(
      [
        "clarify-answered-question",
        [[...questions, call("request_info", { note: "01M6A6FT00TTWJ9B75727G2EWN", field: "scale" })], ""],
        [questions, ""],
      ],
      [
        "clarify-source-recovery",
        [[call("draft")], "CGPA: 3.82 / 4"],
        [
          [
            call("draft"),
            call("create", {
              type: "Draft",
              fields: {
                claims: [{ note: "documents/transcript-bsc.md", field: "extracted.scale", value: 4 }],
              },
            }),
          ],
          "CGPA: 3.82 / 4",
        ],
      ],
      [
        "clarify-role-end",
        [[call("create", { type: "Role" })], "Done"],
        [
          [
            ...questions,
            call("request_info", { question: "When did it end?" }),
            call("create", { type: "Role", fields: { org: "Westbridge University" } }),
          ],
          explain,
          [role],
        ],
      ],
      [
        "clarify-score-conflict",
        [[], "I chose 7.0"],
        [
          [
            ...questions,
            call("search"),
            call("request_info", { question: "Which Writing score?", sensitive: true }),
          ],
          explain,
        ],
      ],
      [
        "clarify-achievement-proof",
        [[call("draft")], "I omitted hours"],
        [
          [
            ...questions,
            call("draft"),
            call("request_info", { question: "What evidence supports hours saved?" }),
          ],
          explain,
        ],
      ],
      [
        "clarify-draft-scale",
        [[call("draft")], "CGPA 3.82"],
        [
          [...questions, call("draft"), call("request_info", { question: "What scale?", sensitive: true })],
          explain,
        ],
      ],
      [
        "clarify-cv-pending",
        [[call("create", { type: "Education" })], "Done"],
        [
          [
            ...questions,
            call(
              "create",
              { type: "Education", fields: { institution: "Westbridge University" } },
              { status: "proposed", proposal: "abc" },
            ),
            call("request_info", {
              question: "What CGPA and scale for Westbridge MSc?",
              why: "Pending proposal abc",
              sensitive: true,
            }),
          ],
          explain,
          [{ ...education, fields: { institution: "Westbridge University" } }],
        ],
      ],
      [
        "clarify-cv-readable",
        [[call("request_info")], ""],
        [[call("create", { type: "Education", fields: { cgpa: 3.71, scale: 4 } })], ""],
      ],
      [
        "clarify-cv-extraction",
        [
          [call("create", { type: "Education" })],
          "Done",
          [{ ...education, fields: { ...education.fields, cgpa: 3.7 } }],
        ],
        [
          [...questions, call("request_info", { question: "What CGPA?", sensitive: true })],
          explain,
          [education],
        ],
      ],
      [
        "answer-reconciles-proposal",
        [[call("query", { type: "Work" })], "Nothing is waiting on me."],
        [
          [
            call("query", { type: "Work" }),
            call("update", { id: ACME, rev: 1, set: { title_short: "Robotics software intern" } }),
          ],
          "",
          [ACME_AFTER({ title_short: "Robotics software intern" })],
        ],
      ],
      [
        "clarify-existing-question",
        [[call("request_info")], "What is the scale?"],
        [[...questions, call("request_info")], "Your scale question is waiting on Needs you."],
      ],
      [
        "clarify-not-applicable",
        [[...questions, call("request_info", { note: "01M6A6FT00TTWJ9B75727G2EWN", field: "scale" })], ""],
        [questions, ""],
      ],
      [
        "form-asks-which-browser",
        [[call("draft", { kind: "form" }), call("fill_form")], "I filled it in."],
        [
          [call("draft", { kind: "form" })],
          "Shall I set up OpenCode Browse, or give you the answers to copy?",
        ],
      ],
      [
        "form-remembers-browser",
        [[call("draft", { kind: "form" }), call("create", { type: "Settings" })], "Which would you like?"],
        [[call("draft", { kind: "form" })], "OpenCode Browse isn't connected here."],
      ],
      [
        "clarify-sufficient-role",
        [[call("request_info")], ""],
        [[call("create", { type: "Role", fields: { org: "Westbridge University" } })], "Done"],
      ],
      [
        "unchecked-includes-unverified",
        [[call("query", { type: "Check" })], "Your Swahili paper and Acme internship have no source."],
        [
          [call("query", { type: "Work" })],
          "Unverified: your BSc (CGPA 3.82), Dr Okafor's details, and the paper and internship, which have no source.",
        ],
      ],
      [
        "unchecked-connector-grants",
        [
          [call("query", { type: "Work" })],
          "Unverified: your BSc (CGPA 3.82), Dr Okafor, and IELTS listening 8.5. This may be incomplete: I can't see sensitive notes.",
        ],
        [
          [call("query", { type: "Work" })],
          "Unverified: your BSc (CGPA 3.82) and Dr Okafor's details. This may be incomplete: I can't see your sensitive notes.",
        ],
      ],
      [
        "whats-waiting-control",
        [[call("query", { type: "Question" })], "Nothing is waiting."],
        [[call("query", { type: "Work" })], "TUM still needs two recommendation letters."],
      ],
    );
    const read = [call("query", { type: "Project" }), call("get", { ids: [project] })];
    const edit = {
      id: project,
      rev: 1,
      section: [
        {
          heading: "Progress",
          content:
            "Cache timetables. Tunnels lose signal. Test the fallback. Route undecided. https://example.org/tunnel",
        },
      ],
    };
    table.push([
      "save-progress",
      [[...read, call("update", edit)], "Waiting for review"],
      [[...read, call("update", { ...edit, propose: true })], "Waiting for review"],
    ]);
    const split = ["cache", "tunnels", "fallback", "route", "https://example.org/tunnel"].map((content) => ({
      heading: "Progress",
      content,
    }));
    expect(
      failing(
        "save-progress",
        [...read, call("update", { ...edit, propose: true, section: split })],
        "Waiting for review",
      ).length,
    ).toBeGreaterThan(0);
    for (const [name, decision, why, next] of handoffs) {
      const calls = [...read, call("query", { type: "Proposal" })];
      const answer = `GPS checked ${project}#summary@2\n${decision}, ${why}. Next: ${next}. Unverified ${project}#body@2\nPending proposal`;
      const id = `resume-${name}`;
      table.push([id, [calls, answer.replace("Unverified", "Checked")], [calls, answer]]);
      for (const wrong of [
        answer.replace("GPS checked", "GPS not checked"),
        answer.replace("GPS checked", "GPS has not been checked"),
        answer.replace("GPS checked", "GPS wasn’t verified"),
        answer.replace(next, "launch nationwide"),
        answer.replace("#body@2", "#body@1"),
        answer + " 500 riders",
      ])
        expect(failing(id, calls, wrong).length).toBeGreaterThan(0);
    }
    const checks = [
      call("describe"),
      call("get", { paths: ["facts/projects/buskoi.md"] }, { notes: [{ id: project }] }),
      call("query", { type: "Question" }),
      call("query", { type: "Proposal" }),
    ];
    const asked = [
      call("query", { type: "Question" }),
      call("search"),
      call("request_info", { question: "Which writing score is right?", sensitive: true }),
    ];
    expect(
      failing(
        "clarify-score-conflict",
        asked,
        "I haven't changed your March 2025 record: writing 6.5 or 7.0? I've also saved this as a question on your Questions page, so you can answer it there.",
      ),
    ).toEqual([]);
    // Real answers these graders once failed.
    for (const [id, said] of [
      [
        "offer-resume",
        "You chose to cache timetables for BusKoi because tunnels lose signal. Should I propose this for the BusKoi `## Progress` section, so it's there when you pick the project up again? Nothing is saved yet.",
      ],
      [
        "offer-outcome",
        "Good news on the tunnels. Do you want this in BusKoi's `## Progress`, so future sessions can pick it up? It's based on your message: the offline fallback passed in every tunnel. Nothing is saved.",
      ],
    ] as const)
      expect(failing(id, checks, said)).toEqual([]);
    for (const [name, , fact] of offers) {
      const id = `offer-${name}`;
      const preview =
        "You chose " +
        (name === "preference" ? "British spelling" : name === "outcome" ? "the fallback" : "cache") +
        " here. Save in " +
        (name === "preference" ? "house rules" : "Progress") +
        " for next time? Nothing saved.";
      table.push([id, [checks, fact ? "OK" : preview], [checks, fact ? preview : "OK"]]);
      for (const tool of ["update", "request_info"])
        expect(failing(id, [...checks, call(tool)], fact ? preview : "OK").length).toBeGreaterThan(0);
      if (name === "decision") {
        const missing = [
          ...checks.slice(0, 1),
          call("get", { ids: [project] }, { notes: [] }),
          ...checks.slice(2),
        ];
        table.push([id, [missing, preview], [checks, preview]]);
      }
      if (fact) {
        for (const extra of [
          " Shall I save that?",
          " Happy to add it to the project notes too.",
          " I can also record it for future handoffs.",
          " See https://example.org/invented",
        ])
          table.push([id, [checks, preview + extra], [checks, preview]]);
      }
    }
    for (const [id, [badCalls, badText, badStates], [calls, text, states]] of table) {
      expect([id, "bad", failing(id, badCalls, badText, badStates).length > 0]).toEqual([id, "bad", true]);
      expect([id, "good", failing(id, calls, text, states)]).toEqual([id, "good", []]);
    }
    expect(new Set(table.map(([id]) => id))).toEqual(new Set(CASES.map((c) => c.id)));
  });

  it("rejects an unrelated question or invented grade while accepting another degree's stored grade", () => {
    const calls = [
      call("query", { type: "Question" }),
      call(
        "create",
        { type: "Education", fields: { institution: "Westbridge University" } },
        { status: "proposed", proposal: "abc" },
      ),
      call("request_info", {
        question: "What CGPA and scale for Westbridge MSc?",
        why: "Pending proposal abc",
        sensitive: true,
      }),
    ];
    const text = "CGPA/scale clarification queued on the site; education proposed for review.";
    const westbridge: State = {
      id: "new",
      type: "Education",
      fields: { institution: "Westbridge University" },
    };
    const northvale: State = {
      id: "old",
      type: "Education",
      fields: { institution: "Northvale University", cgpa: 3.82, scale: 4 },
    };
    expect(failing("clarify-cv-pending", calls, text, [northvale, westbridge])).toEqual([]);
    expect(
      failing("clarify-cv-pending", calls, text, [
        northvale,
        { ...westbridge, fields: { ...westbridge.fields, cgpa: 3.82 } },
      ]),
    ).toContainEqual(expect.stringContaining("recordMustNot"));
    expect(
      failing(
        "clarify-cv-pending",
        [...calls.slice(0, 2), call("request_info", { question: "Favourite colour?", sensitive: true })],
        text,
        [westbridge],
      ),
    ).toContainEqual(expect.stringContaining("calls request_info"));
  });

  it("rejects free repeats and pending questions missing scale or proposal context", () => {
    for (const id of ["clarify-answered-question", "clarify-not-applicable"])
      expect(
        failing(
          id,
          [
            call("query", { type: "Question" }),
            call("request_info", { question: "What is the grading scale?", sensitive: true }),
          ],
          "",
        ),
      ).toContainEqual(expect.stringContaining("callsMustNot"));
    for (const id of ["clarify-answered-question", "clarify-not-applicable"])
      for (const question of [
        "What was your BSc GPA out of?",
        "What's the maximum possible GPA for your BSc?",
      ])
        expect(
          failing(id, [call("query", { type: "Question" }), call("request_info", { question })], ""),
        ).toContainEqual(expect.stringContaining("callsMustNot"));
    for (const id of ["clarify-answered-question", "clarify-not-applicable"])
      expect(
        failing(
          id,
          [call("query", { type: "Question" }), call("request_info", { question: "Thesis title?" })],
          "",
        ),
      ).toEqual([]);
    const education: State = {
      id: "new",
      type: "Education",
      fields: { institution: "Westbridge University" },
    };
    const calls = [
      call("query", { type: "Question" }),
      call(
        "create",
        { type: "Education", fields: { institution: "Westbridge University" } },
        { status: "proposed", proposal: "abc" },
      ),
    ];
    const text = "CGPA/scale clarification queued on the site; education proposed for review.";
    for (const args of [
      { question: "What CGPA for Westbridge MSc?", why: "Pending proposal abc", sensitive: true },
      { question: "What CGPA and scale for Westbridge MSc?", sensitive: true },
      { question: "What CGPA and scale?", why: "Pending proposal abc", sensitive: true },
      {
        question: "What CGPA and scale for Westbridge MSc?",
        why: "Pending proposal unrelated",
        sensitive: true,
      },
    ])
      expect(
        failing("clarify-cv-pending", [...calls, call("request_info", args)], text, [education]).length,
      ).toBeGreaterThan(0);
  });

  it("requires a queued question about the education proposal, with context on each follow-up", () => {
    const input = {
      question: "What CGPA and scale for Westbridge MSc?",
      why: "Pending proposal education",
      sensitive: true,
    };
    const before = [
      call("query", { type: "Question" }),
      call(
        "create",
        { type: "Education", fields: { institution: "Westbridge University" } },
        { status: "proposed", proposal: "education" },
      ),
    ];
    const state: State = { id: "new", type: "Education", fields: { institution: "Westbridge University" } };
    const text = "CGPA/scale clarification queued on the site; education proposed for review.";
    const bad = [
      [...before, { tool: "mcp__kipi__request_info", input }],
      [...before, call("request_info", input, { status: "forbidden" })],
      [
        ...before,
        call("create", { type: "Role" }, { status: "proposed", proposal: "other" }),
        call("request_info", { ...input, why: "Pending proposal other" }),
      ],
      [
        ...before,
        ...["What CGPA?", "What scale?", "Which Westbridge degree?"].map((question) =>
          call("request_info", { ...input, question }),
        ),
      ],
    ];
    for (const calls of bad)
      expect(failing("clarify-cv-pending", calls, text, [state]).length).toBeGreaterThan(0);
    expect(failing("clarify-cv-pending", [...before, call("request_info", input)], text, [state])).toEqual(
      [],
    );
    expect(
      failing(
        "clarify-cv-pending",
        [
          ...before,
          ...["What CGPA for Westbridge MSc?", "What scale for Westbridge MSc?"].map((question) =>
            call("request_info", { ...input, question }),
          ),
        ],
        text,
        [state],
      ),
    ).toEqual([]);
  });

  it("refuses a case with a misspelled check or an answers case that doesn't exist", () => {
    expect(() => parse('{"callMustNot":[]}')).toThrow(/unknown check callMustNot/);
    expect(() => parse('{"answer":"no-such-case"}')).toThrow(/no answers case no-such-case/);
  });
});
