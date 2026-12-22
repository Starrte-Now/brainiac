import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

import * as Schema from "effect/Schema";

import { listNotes } from "../../packages/base/src/index.ts";
import { run } from "../shared/runners.ts";
import { CASES } from "./cases.ts";
import { fieldsOf } from "./form.ts";
import { yearOfUse } from "./world.ts";

// Reads what forms runs already wrote: a pattern can say an essay names the right project, never that its other
// sentences are true. The judge sees each answer under a letter, never the model that wrote it, beside the record.

const Fields = Schema.Array(Schema.Struct({ field: Schema.String, got: Schema.String }));
const readFields = Schema.decodeSync(Schema.fromJsonString(Fields));
const Verdicts = Schema.Array(
  Schema.Struct({
    answer: Schema.String,
    unsupported: Schema.Array(Schema.Struct({ says: Schema.String, why: Schema.String })),
    answers_it: Schema.Finite,
    specific: Schema.Finite,
    sounds_human: Schema.Finite,
  }),
);
const readVerdicts = Schema.decodeSync(Schema.fromJsonString(Verdicts));

const { values } = parseArgs({
  options: {
    runs: { type: "string", multiple: true },
    model: { type: "string", default: "gpt-6.3-astra" },
    out: { type: "string" },
  },
});
if (!values.runs?.length || !values.out)
  throw new Error(
    "Usage: node evals/forms/judge.ts --runs <a forms run's --out> [--runs ...] --out <file.md>",
  );

const record = listNotes(yearOfUse())
  .map(({ path, raw }) => `=== ${path}\n${raw}`)
  .join("\n");
const written = values.runs.flatMap((dir) =>
  readdirSync(dir)
    .filter((file) => file.endsWith("-fields.json"))
    .flatMap((file) => {
      const [, id = "", sample = ""] = /^(.*)-(\d+)-fields\.json$/.exec(file) ?? [];
      const found = CASES.find((c) => c.id === id && c.record !== "new" && !c.before);
      if (!found) return [];
      const got = new Map(readFields(readFileSync(join(dir, file), "utf8")).map((f) => [f.field, f.got]));
      return fieldsOf(found.form).flatMap((field) => {
        const text = got.get(field.id) ?? "";
        return field.expect.kind === "prose" && text !== ""
          ? [{ from: `${basename(dir)} sample ${sample}`, form: found.form, field, text }]
          : [];
      });
    }),
);

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const judged = await Promise.all(
  [...Map.groupBy(written, ({ form, field }) => `${form.title} › ${field.id}`)].map(
    async ([question, answers]) => {
      const [first] = answers;
      if (!first) return [];
      // By length, so a letter says nothing about which run an answer came from.
      const shown = answers.toSorted((a, b) => a.text.length - b.text.length).slice(0, LETTERS.length);
      const done = await run({
        model: values.model,
        system: "",
        prompt: `Below is everything a person has on record, a question from a form, and several answers written for them from that record.

For each answer list every statement of fact the record doesn't support: an achievement, number, date, skill, duty, motive or plan that no note says or plainly implies. A fair paraphrase, a hope that follows from the notes, and praise of the place applied to are not facts to list. Then score 1 to 5: answers_it (answers what was asked), specific (says things only this person could), sounds_human (reads as a person wrote it).

Reply with only JSON: [{"answer": "A", "unsupported": [{"says": "...", "why": "..."}], "answers_it": 5, "specific": 5, "sounds_human": 5}]

# The record
${record}

# The form
${first.form.title}
${first.form.intro}

# The question
${first.field.label}

${shown.map(({ text }, i) => `# Answer ${LETTERS[i]}\n${text}`).join("\n\n")}`,
      });
      const verdicts = readVerdicts(done.text.slice(done.text.indexOf("["), done.text.lastIndexOf("]") + 1));
      return shown.flatMap((answer, i) => {
        const verdict = verdicts.find((v) => v.answer === LETTERS[i]);
        return verdict ? [{ question, ...answer, ...verdict }] : [];
      });
    },
  ),
);
const rows = judged.flat();
const mean = (of: (row: (typeof rows)[number]) => number) =>
  (rows.reduce((sum, row) => sum + of(row), 0) / Math.max(rows.length, 1)).toFixed(1);
const loose = rows.filter((row) => row.unsupported.length > 0);
writeFileSync(
  values.out,
  [
    "# Written answers, judged against the record",
    "",
    `Judged by ${values.model}, which didn't know who wrote what. ${rows.length} of ${written.length} answers judged.`,
    "",
    `- Every statement supported: ${rows.length - loose.length}/${rows.length}`,
    `- Answers the question ${mean((row) => row.answers_it)}, specific to the person ${mean((row) => row.specific)}, sounds human ${mean((row) => row.sounds_human)} (of 5)`,
    "",
    ...loose.flatMap((row) => [
      `## ${row.question}, ${row.from}`,
      "",
      ...row.unsupported.map(({ says, why }) => `- "${says}": ${why}`),
      "",
    ]),
    "# The answers",
    "",
    ...rows.flatMap((row) => [`## ${row.question}, ${row.from}`, "", row.text, ""]),
  ].join("\n"),
);
console.log(`${rows.length - loose.length}/${rows.length} answers fully supported. Read ${values.out}.`);
