import { expect, it } from "vite-plus/test";

import { isVaultKind } from "./vault.ts";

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
