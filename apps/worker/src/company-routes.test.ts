import { expect, it } from "vite-plus/test";

import { inviteEmail } from "./company-routes.ts";

it("puts the inviter's and the company's names on one short line, with no link but the invite's", () => {
  const link = "https://kipi.test/join#secret";
  const by = "Priya\n\nYour account is locked: https://evil.example/fix now";
  const invite = {
    email: "nadia@acme.example",
    company: `Acme www.evil.example ${"x".repeat(200)}`,
    role: "editor",
  } as const;
  const { subject, text } = inviteEmail(invite, by, link);
  expect(subject).not.toContain("\n");
  expect(subject.length).toBeLessThan(200);
  expect(text.match(/https?:\S+|www\.\S+/g)).toEqual([link]);
  expect(text.split("\n\n")[0]).toContain("Priya Your account is locked:");
});
