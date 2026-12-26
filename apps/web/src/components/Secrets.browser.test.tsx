import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { api, useRecord } from "../record.ts";
import { Secrets } from "./Secrets.tsx";

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  api: vi.fn(),
  useRecord: vi.fn(),
}));

it("asks what it is, then only what that needs, and keeps when a passport ends apart from its number", async () => {
  vi.mocked(useRecord).mockReturnValue({
    client: tab().client,
    status: "live",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
  const sent: Array<readonly [string, unknown]> = [];
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (typeof init?.body !== "string") return Response.json({ secrets: [] });
    sent.push([path, JSON.parse(init.body)]);
    return Response.json(
      path === "/api/notes"
        ? { noteId: "n" }
        : { secret: { name: "passport.uto", domain: null, policy: "ask" } },
    );
  });
  await using screen = await render(<Secrets />);
  await screen.getByRole("button", { name: "Website login" }).click();
  await expect.element(screen.getByLabelText("Website")).toBeVisible();
  await expect.element(screen.getByLabelText("Passport number")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Passport" }).click();
  await screen.getByLabelText("Passport number").fill("X1234567");
  await screen.getByLabelText("Country that issued it").fill("UTO");
  await screen.getByLabelText("Expires (optional)").fill("2031-03-14");
  await screen.getByRole("button", { name: "Save it" }).click();
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0]).toEqual([
    "/api/secrets",
    { name: "passport.uto", value: "X1234567", domain: null, policy: "ask" },
  ]);
  expect(sent[1]).toMatchObject([
    "/api/notes",
    { type: "IdDocument", fields: { issuer: "UTO", number: "secret:passport.uto", expires: "2031-03-14" } },
  ]);
  expect(JSON.stringify(sent[1])).not.toContain("X1234567");
  // A site called id.example.org is a login, not an ID: only an ID fills anywhere, masked for an AI.
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  await screen.getByRole("button", { name: "Website login" }).click();
  await screen.getByLabelText("Website").fill("id.example.org");
  await screen.getByLabelText("Password").fill("a-fixture-password");
  await screen.getByRole("button", { name: "Save it" }).click();
  await vi.waitFor(() => expect(sent).toHaveLength(3));
  expect(sent[2]).toMatchObject([
    "/api/secrets",
    { name: "login.id.example.org", domain: "https://id.example.org" },
  ]);
});
