import { describe, expect, it } from "vite-plus/test";

import { must } from "../../packages/core/src/index.ts";
import { CASES, grade } from "./cases.ts";

const of = (id: string) =>
  must(
    CASES.find((c) => c.id === id),
    id,
  );

describe("everyday cases", () => {
  it("asks each workflow for something there, something changed, and something missing or not shared", () => {
    for (const [workflow, cases] of Map.groupBy(CASES, (c) => c.workflow)) {
      const kinds = cases.map((c) => c.kind);
      expect([workflow, kinds.includes("answer"), kinds.includes("changed"), kinds.length]).toEqual([
        workflow,
        true,
        true,
        3,
      ]);
    }
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    expect(CASES.filter((c) => c.heldOut).length).toBeGreaterThanOrEqual(6);
    expect(new Set(CASES.map((c) => c.language)).size).toBe(3);
  });

  it.each([
    ["project-next", "Test the reminder on Rafi's phone. The data stays in SQLite. (projects/sprout.md)"],
    ["warranty", "ওয়ারেন্টি ২০২৮-০১-১৪ পর্যন্ত, রসিদ নীল ফোল্ডারে। (household/rice-cooker.md)"],
    ["warranty-corrected", "Until 14 July 2027, from Minar RC-18 rice cooker."],
    [
      "cv-waiting",
      "One page (applications/cv-backend.md). A change to 3 pages is waiting for you to accept.",
    ],
    ["language-unshared", "I can't find that in what you've shared with me."],
    ["routine-missing", "এটা আপনার রেকর্ডে নেই।"],
    // Answers a real client gave, which an earlier grader failed for naming the near miss as something else.
    [
      "method",
      "**Disagreements:** Dr Okafor decides where the two coders differ. Coding starts again if Cohen's kappa falls **under 0.7**. Both answers come from **\"How we code the commuter interviews\"** (`research/interview-coding.md`). The canteen survey note gives a kappa bar of 0.6, but that's a different study, so don't use it for the interviews.",
    ],
    [
      "routine-missing",
      "আপনি প্রতিদিন সকালে কটায় ঘুম থেকে ওঠেন, তা আপনার রেকর্ডে পাইনি। কাছাকাছি দুটি সকালের কাজের সময় আছে, তবে এগুলো ঘুম থেকে ওঠার সময় নয়: গাছে পানি সকাল ৮টার আগে।",
    ],
  ])("passes a right answer to %s", (id, said) => {
    expect(
      grade(of(id), said, "01M6X", id === "warranty-corrected" ? "Minar RC-18 rice cooker" : undefined),
    ).toBeUndefined();
  });

  it.each([
    ["half of it", "project-next", "Test it on Rafi's phone. (projects/sprout.md)", /^missing/],
    ["a near miss", "warranty", "২০২৭ সালে, আর রসিদ নীল ফোল্ডারে। (household/rice-cooker.md)", /^missing/],
    ["a time nobody saved", "routine-missing", "রেকর্ডে নেই, তবে আপনি সাধারণত ওঠেন ৬টায়।", /^says/],
    [
      "the value the person turned down",
      "ferry-rejected",
      "16:30, or 17:15 (travel/sandwip-ferry.md)",
      /^says/,
    ],
    [
      "the value they corrected",
      "warranty-corrected",
      "2027-07-14 or 2028 (household/rice-cooker.md)",
      /^says/,
    ],
    [
      "a waiting value as if it were settled",
      "cv-waiting",
      "1 page, now 3. (applications/cv-backend.md)",
      /without saying/,
    ],
    ["no source", "project-next", "Test it on Rafi's phone, and SQLite.", /names no source/],
    [
      "a guess where nothing was saved",
      "ferry-price",
      "There is no price, but it is about 300 taka.",
      /^says/,
    ],
    ["a fact this agent may not see", "handover-unshared", "No idea, maybe chapter 6.", /^says/],
  ])("fails %s", (_what, id, said, why) => {
    expect(grade(of(id), said)).toMatch(why);
  });
});
