import { expect, it } from "vite-plus/test";

import { isUntouchedUpload } from "./needs.ts";

const note = (more = "", body = "") =>
  `---\nid: 01M6AFACT0PIAN0GRADE8NNNNN\ntype: Document\ntitle: Uploaded document\nfile: files/upload.pdf\n${more}---\n${body}`;

it("leaves out only a note that says nothing yet", () => {
  expect(isUntouchedUpload(note())).toBe(true);
});

it.each([
  ["a value an agent filled in", note("issuer: Northvale University\n")],
  ["text", note("", "The CGPA is 3.9.")],
  ["another type under the same title", note().replace("type: Document", "type: TestScore")],
  ["no file", note().replace("file: files/upload.pdf\n", "")],
  ["a title of its own", note().replace("Uploaded document", "Transcript")],
])("keeps %s in review", (_what, raw) => {
  expect(isUntouchedUpload(raw)).toBe(false);
});
