import { parseNote } from "@brainiac/core";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { IELTS_2026, manifest, tab } from "../../test/tab.ts";
import { fieldsOf } from "../fields.ts";
import { FieldForm } from "./FieldForm.tsx";

/** Holds the save that fires once typing pauses, so the person stays mid-edit until the test moves on. */
function holdTypingTimer(): Disposable {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
}

it("keeps what the person is typing when another tab's change lands, and saves it when they leave the field", async () => {
  const { client, push } = tab(IELTS_2026);
  const overallOf = () => parseNote(client.working(IELTS_2026.id) ?? "").data["overall"];
  // As NotePane does: the fields come from the tab's working copy on every render.
  const form = () => (
    <FieldForm
      fields={fieldsOf(parseNote(client.working(IELTS_2026.id) ?? "").data, manifest)}
      client={client}
      noteId={IELTS_2026.id}
      manifest={manifest}
      schema
      disabled={false}
    />
  );
  await using screen = await render(form());
  using _ = holdTypingTimer();
  const overall = screen.getByRole("textbox", { name: /^overall/ });
  await userEvent.fill(overall, "8.5");

  push(IELTS_2026, IELTS_2026.raw.replace("overall: 8.0", "overall: 7.5"));
  await screen.rerender(form());
  await expect.element(overall).toHaveValue("8.5");
  expect(overallOf()).toBe(7.5);

  // Leaving the field saves at once (vi.waitFor would advance the held timer and save it the other way).
  await userEvent.tab();
  expect(overallOf()).toBe(8.5);
});

it("saves a date only once the person leaves it, never the wrong years it passes through while typed", async () => {
  const { client } = tab(IELTS_2026);
  const expiresOf = () => String(parseNote(client.working(IELTS_2026.id) ?? "").data["expires"]);
  const form = () => (
    <FieldForm
      fields={fieldsOf(parseNote(client.working(IELTS_2026.id) ?? "").data, manifest)}
      client={client}
      noteId={IELTS_2026.id}
      manifest={manifest}
      schema
      disabled={false}
    />
  );
  await using screen = await render(form());
  const expires = screen.getByLabelText(/^expires/);
  await userEvent.click(expires);
  // What Chromium reports after the first digit of a new year, as the person types it over the old one.
  await userEvent.fill(expires, "0002-11-02");
  expect(expiresOf()).toBe("2028-11-02");
  // Left there, half typed, the old date stays.
  (expires.element() as HTMLInputElement).blur();
  await expect.element(expires).toHaveValue("2028-11-02");
  expect(expiresOf()).toBe("2028-11-02");
  await userEvent.fill(expires, "2029-11-02");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(expiresOf()).toBe("2029-11-02"));

  // A partial date in an empty input never fires change in Chromium.
  await userEvent.fill(expires, "");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(expiresOf()).toBe("undefined"));
  await screen.rerender(form());
  const input = expires.element() as HTMLInputElement;
  input.focus();
  await userEvent.keyboard("{Home}05");
  expect(input.validity.badInput).toBe(true);
  input.blur();
  await expect.element(expires).toBeValid();
  await expect.element(expires).toHaveValue("");
});

it("links and removes a project source by path without copying the path into the claim", async () => {
  const id = "01M8RETR1EVA00000000000014";
  const raw = `---
id: ${id}
type: ProjectClaim
project: 01M8RETR1EVA00000000000013
attribution: personal
claim: Built the map view
---
`;
  const log = {
    id: "01M8RETR1EVA00000000000016",
    path: "documents/support.md",
    raw: "---\nid: 01M8RETR1EVA00000000000016\ntype: Document\n---\n",
  };
  const { client } = tab({ id, path: "facts/projects/claims/map.md", raw }, log);
  const form = () => (
    <FieldForm
      fields={fieldsOf(parseNote(client.working(id) ?? "").data, manifest)}
      client={client}
      noteId={id}
      manifest={manifest}
      schema
      disabled={false}
    />
  );
  await using screen = await render(form());
  const source = screen.getByRole("combobox", { name: /^source/ });
  await userEvent.selectOptions(source, log.id);
  expect(client.working(id)).toContain("source: " + log.id);
  await screen.rerender(form());
  await userEvent.selectOptions(source, "");
  expect(client.working(id)).not.toContain("source:");
});
