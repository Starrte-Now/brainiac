// Repro for #293: the field view names a source's document and page as plain text, with nothing to open it.
// The first test passes and records what the person sees today. The second asserts the wanted behaviour (an action
// that opens the cited page), so it fails on main.
import { parseNote } from "@brainiac/core";
import { expect, it } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { IELTS_2026, manifest, tab } from "../../test/tab.ts";
import { fieldsOf } from "../fields.ts";
import { FieldForm } from "./FieldForm.tsx";

// The fixture's November IELTS note cites `{id: trf, resource: ../../documents/ielts-trf-2026.md, page: 1, ...}`.
const form = () => {
  const { client } = tab(IELTS_2026);
  return (
    <FieldForm
      fields={fieldsOf(parseNote(IELTS_2026.raw).data, manifest)}
      client={client}
      noteId={IELTS_2026.id}
      manifest={manifest}
      schema
      disabled={false}
    />
  );
};

it("shows the source as its file name and page, in text with no link or button", async () => {
  await using screen = await render(form());
  const source = screen.getByText("ielts-trf-2026.md, page 1");
  await expect.element(source).toBeVisible();
  expect(source.element().closest("a, button")).toBeNull();
  expect(screen.container.querySelectorAll("a").length).toBe(0);
});

it("offers one action that opens the cited source at its page", async () => {
  await using screen = await render(form());
  await expect.element(screen.getByRole("link", { name: /ielts-trf-2026.*page 1/i })).toBeVisible();
});
