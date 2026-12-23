import { expect, it } from "vite-plus/test";

import { isVaultKind, likelyKind, namesPrivate } from "./file-kinds.ts";

it.each([
  "passport",
  "old-passport",
  "national-id",
  "id-card",
  "identity-card",
  "student-id",
  "nid",
  "visa",
  "residence-permit",
  "driving-licence",
  "drivers-license",
  "bank-statement",
  "bank-statements",
  "my-bank-statement",
  "credit-card-statement",
  "passports",
  "old-visas",
  "uk-residence-permit",
  "work-permit",
  "full-driving-licence",
])("keeps %s in the vault", (kind) => expect(isVaultKind(kind)).toBe(true));

it.each([
  "transcript",
  "test-report",
  "photo",
  "cv",
  "letter",
  "birth-certificate",
  "statement-of-purpose",
  "video-idea",
  "video",
  "nursing-licence",
])("leaves %s to the checks", (kind) => expect(isVaultKind(kind)).toBe(false));

it.each([
  "Driving Licence (front).pdf",
  "drivers-license.pdf",
  "Nadia_NID.pdf",
  "Bank letter.pdf",
  "Statement March reference 1234.pdf",
  "Certificate photo.pdf",
])("takes the name %s for a private file", (name) => expect(namesPrivate(name)).toBe(true));

it.each(["Nursing licence.pdf", "IELTS score.pdf", "Statement of Purpose, TUM.pdf"])(
  "leaves the name %s to the checks",
  (name) => expect(namesPrivate(name)).toBe(false),
);

it("reads a driving licence as an ID and a statement of purpose as no bank statement", () => {
  expect(likelyKind("driving licence.pdf")).toBe("national-id");
  expect(likelyKind("Driver's License.pdf")).toBe("national-id");
  expect(likelyKind("nursing-licence.pdf")).toBe("certificate");
  expect(likelyKind("statement-of-purpose.pdf")).toBeUndefined();
  expect(likelyKind("statement march.pdf")).toBe("bank-statement");
});
