/** What a page plainly says, found by the words printed beside it. Nothing is guessed: what isn't there is asked for. */
export interface Read {
  readonly values: Readonly<Record<string, string>>;
  /** The page the grade or score is on, counted from 1. */
  readonly page: number;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMBER = String.raw`(\d{1,3}(?:[.,]\d{1,2})?)`;
const GRADE = new RegExp(
  String.raw`(?:cumulative (?:gpa|grade point average)|c\.?g\.?p\.?a\.?|overall gpa)\s*[:=]?\s*${NUMBER}(?:\s*(?:/|out of|on a scale of|of)\s*${NUMBER})?`,
  "i",
);
const FINISHED =
  /(?:completed|graduated|conferred|awarded|date of (?:completion|graduation|award))(?: on| in)?\s*:?\s*(?:\d{1,2}\s+)?([a-z]{3,9})\.?\s+(?:\d{1,2},\s+)?(\d{4})/i;
const DEGREE =
  /(?:programme|program|degree|course of study)\s*:\s*([^\n]{3,80}?)(?:\.\s|\.?\s{2,}|\.?\n|\.?$)/i;
const SCHOOL =
  /^\s*(.{0,60}\b(?:University|College|Institute of|Polytechnic|Academy)\b.{0,40}?)(?:\s{2,}|\s*$)/im;
const BAND = new RegExp(String.raw`overall(?: band)?(?: score)?\s*:?\s*${NUMBER}`, "i");
const TAKEN = /(?:test date|date of test)\s*:?\s*(\d{1,2})[\s/-]+([a-z]{3,9})[\s/-]+(\d{4})/i;

const monthOf = (name = "") => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
const two = (n: number) => String(n).padStart(2, "0");
const plain = (number: string) => number.replace(",", ".");

const present = (values: Readonly<Record<string, string | undefined>>) =>
  Object.fromEntries(Object.entries(values).flatMap(([name, value]) => (value ? [[name, value]] : [])));

export function readTranscript(pages: ReadonlyArray<string>): Read {
  const all = pages.join("\n");
  const at = pages.findIndex((page) => GRADE.test(page));
  const grade = GRADE.exec(all);
  const done = FINISHED.exec(all);
  const month = monthOf(done?.[1]);
  return {
    page: at === -1 ? 1 : at + 1,
    values: present({
      degree: DEGREE.exec(all)?.[1]?.trim(),
      institution: SCHOOL.exec(all)?.[1]?.trim(),
      end: done && month > 0 ? `${done[2]}-${two(month)}` : undefined,
      cgpa: grade?.[1] && plain(grade[1]),
      scale: grade?.[2] && plain(grade[2]),
    }),
  };
}

export function readTestReport(pages: ReadonlyArray<string>): Read {
  const all = pages.join("\n");
  const at = pages.findIndex((page) => BAND.test(page));
  const taken = TAKEN.exec(all);
  const month = monthOf(taken?.[2]);
  const score = BAND.exec(all)?.[1];
  return {
    page: at === -1 ? 1 : at + 1,
    values: present({
      test: /\bIELTS\b/.test(all) && /\bacademic\b/i.test(all) ? "ielts-academic" : undefined,
      overall: score && plain(score),
      date: taken && month > 0 ? `${taken[3]}-${two(month)}-${two(Number(taken[1]))}` : undefined,
    }),
  };
}
