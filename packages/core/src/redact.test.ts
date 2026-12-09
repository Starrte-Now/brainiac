import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { scan } from "./checks.ts";
import { redact } from "./redact.ts";

/** Bengali digits, as a Bangla question writes them. */
const BENGALI = (n: string) => n.replaceAll(/\d/g, (d) => String.fromCodePoint(0x09e6 + Number(d)));

describe("redact", () => {
  it.each([
    [
      "my passport number is A1234567, when does it expire?",
      "my passport number is [number], when does it expire?",
    ],
    ["IELTS TRF 26GB001234KARN001A", "IELTS TRF [number]"],
    ["visa reference AB12CD3", "visa reference [id]"],
    ["call me on +880 1712-345678", "call me on [number]"],
    ["call (555) 123-4567 or 555.123.4567", "call [number] or [number]"],
    ["card 4111 1111 1111 1111", "card [number]"],
    ["card 4111.1111.1111.1111", "card [number]"],
    ["account 12_34_56_78", "account [number]"],
    [`NID ${BENGALI("1990123456789")}`, "NID [number]"],
    ["email nadia.karim@example.edu about it", "email [email] about it"],
    ["see https://example.edu/apply?id=9 for it", "see [url] for it"],
    ["log in at portal.example.edu/apply?id=9", "log in at [url]"],
    ["use secret:bank-login for the portal", "use [secret] for the portal"],
    ["my password is hunter2, is it saved?", "my password [secret], is it saved?"],
    ["my password for the TUM portal is hunter2", "my password [secret]"],
    ["the PIN code is 1234. What's next?", "the PIN [secret]. What's next?"],
    ["What's my PIN?", "What's my PIN?"],
    ["my password is hunter.2x", "my password [secret]"],
    ["PIN, 4821", "PIN, [secret]"],
    ["What's my PIN? 4821", "What's my PIN? [secret]"],
    ["PIN: 4821", "PIN [secret]"],
    ["the key demo_Qx7v2LmN9pR4sT8wY3zK broke", "the key [secret] broke"],
    ["paste fixture-Zk4Rt9Wq2Lm7Xv5Np8Hs here", "paste [secret] here"],
    ["student id 20231045", "student id [number]"],
    ["born 2001-03-14", "born [number]"],
  ])("takes out what could identify a document, an account or a login: %s", (question, kept) => {
    expect(redact(question)).toBe(kept);
  });

  it.each([
    "What was my IELTS writing score, 7.5 or 8.0?",
    "Which schools am I applying to for 2027?",
    "What's my CGPA on a 4 scale?",
    "আমার IELTS স্কোর কত?",
    "Which grant paid for my MSc in 2026 and 2027?",
    "Did I pass the exam, and what are my key achievements?",
    "What is my course code for CS101?",
  ])("keeps a question with nothing identifying whole: %s", (question) => {
    expect(redact(question)).toBe(question);
  });

  it("keeps none of a text the upload checks still flag, and cuts the rest short", () => {
    expect(redact("P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<")).toBe("[redacted]");
    expect(redact(`IELTS ${"score ".repeat(200)}`).length).toBe(500);
    expect(redact(`line\u0000break${String.fromCodePoint(0x202e)}here`)).toBe("line break here");
  });

  it("takes out a number of seven or more digits however it is grouped", () => {
    const separator = fc.constantFrom(" ", "-", ".", "_", "/", "(", ")", " ", ",");
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.stringMatching(/^\d{1,4}$/), separator), { minLength: 2, maxLength: 6 }),
        (groups) => {
          const number = groups.map(([group, sep]) => group + sep).join("");
          fc.pre(number.replaceAll(/\D/g, "").length >= 7);
          expect(redact(`my number is ${number} thanks`)).not.toMatch(/\d{3}/);
        },
      ),
    );
  });

  it("never leaves anything the upload checks find", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme-ascii", maxLength: 200 }), (text) => {
        expect(scan(redact(text))).toEqual([]);
      }),
    );
  });
});
