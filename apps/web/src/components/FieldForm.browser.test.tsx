import { parseNote } from "@kipi/core";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { IELTS_2025, IELTS_2026, manifest, tab } from "../../test/tab.ts";
import { fieldsOf } from "../fields.ts";
import { FieldForm } from "./FieldForm.tsx";

function holdTypingTimer(): Disposable {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
}

it("keeps what the person is typing when another tab's change lands, and saves it when they leave the field", async () => {
  const { client, push } = tab(IELTS_2026);
  const overallOf = () => parseNote(client.working(IELTS_2026.id) ?? "").data["overall"];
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
  const overall = screen.getByRole("textbox", { name: /^Overall/ });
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
  const expiresOf = () => parseNote(client.working(IELTS_2026.id) ?? "").data["expires"];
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
  const expires = screen.getByLabelText(/^Expires/);
  const dateInput = () => {
    const input = expires.element();
    if (!(input instanceof HTMLInputElement)) throw new Error("Expected a date input");
    return input;
  };
  await userEvent.click(expires);
  // What Chromium reports after the first digit of a new year, as the person types it over the old one.
  await userEvent.fill(expires, "0002-11-02");
  expect(expiresOf()).toBe("2028-11-02");
  dateInput().blur();
  await expect.element(expires).toHaveValue("2028-11-02");
  expect(expiresOf()).toBe("2028-11-02");
  await userEvent.fill(expires, "2029-11-02");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(expiresOf()).toBe("2029-11-02"));

  // A partial date in an empty input never fires change in Chromium.
  await userEvent.fill(expires, "");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(expiresOf()).toBeUndefined());
  await screen.rerender(form());
  const input = dateInput();
  input.focus();
  await userEvent.keyboard("{Home}05");
  expect(input.validity.badInput).toBe(true);
  input.blur();
  await expect.element(expires).toBeValid();
  await expect.element(expires).toHaveValue("");
});

it("opens a source from the keyboard and returns focus to the same field", async () => {
  const { client } = tab(IELTS_2026, { ...IELTS_2025, path: "documents/ielts-trf-2026.md" });
  await using screen = await render(
    <FieldForm
      fields={fieldsOf(parseNote(IELTS_2026.raw).data, manifest)}
      client={client}
      noteId={IELTS_2026.id}
      manifest={manifest}
      schema
      disabled={false}
    />,
  );
  const source = screen.getByRole("button", { name: "IELTS Academic, March 2025, page 1" });
  const button = source.element();
  if (!(button instanceof HTMLButtonElement)) throw new Error("Expected a button");
  button.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("dialog").getByText(/Current revision 3/)).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(source).toHaveFocus();
});

it("keeps the opened citation across a reorder and does not mark a sibling field checked", async () => {
  const { client } = tab(
    { ...IELTS_2026, raw: IELTS_2026.raw.replace("[overall, sections]", "[sections.reading]") },
    IELTS_2025,
  );
  const cite = IELTS_2026.id + "#sections.writing@3";
  const other = IELTS_2025.id + "#body@3";
  const first = { id: "first", resource: cite };
  const second = { id: "second", resource: cite };
  const form = (...sources: Array<string | typeof first>) => (
    <FieldForm
      fields={fieldsOf({ sources }, manifest)}
      client={client}
      noteId={IELTS_2025.id}
      manifest={manifest}
      schema
      disabled={false}
    />
  );
  await using screen = await render(form(first, second, other));
  await userEvent.click(
    screen.getByRole("button", { name: "IELTS Academic, November 2026: Writing" }).first(),
  );
  await screen.rerender(form(other, second, first));
  await expect.element(screen.getByText("sections.writing · Unchecked")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(screen.getByRole("button", { name: "IELTS Academic, November 2026: Writing" }).last())
    .toHaveFocus();
});

it("opens an ID citation before its sensitive note arrives and fills it in when sync catches up", async () => {
  const { client } = tab(IELTS_2025);
  const cite = IELTS_2026.id + "#overall@3";
  const form = () => (
    <FieldForm
      fields={fieldsOf({ sources: [cite] }, manifest)}
      client={client}
      noteId={IELTS_2025.id}
      manifest={manifest}
      schema
      disabled={false}
    />
  );
  await using screen = await render(form());
  await userEvent.click(screen.getByRole("button", { name: cite }));
  const dialog = screen.getByRole("dialog");
  await expect.element(dialog.getByText(/Reconnect/)).toBeVisible();
  client.state.remote.set(IELTS_2026.id, {
    path: IELTS_2026.path,
    raw: IELTS_2026.raw,
    class: "sensitive",
    rev: 3,
  });
  await screen.rerender(form());
  expect(dialog.element().textContent).toContain("overall · Checked");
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
  await userEvent.click(screen.getByRole("button", { name: "Add a detail" }));
  const source = screen.getByRole("combobox", { name: /^Source/ });
  await source.click();
  await screen.getByRole("option").nth(1).click();
  expect(client.working(id)).toContain("source: " + log.id);
  await screen.rerender(form());
  await source.click();
  await screen.getByRole("option", { name: "No source" }).click();
  expect(client.working(id)).not.toContain("source:");
});

const BUSKOI = {
  id: "01M6AF00000000000000000201",
  path: "facts/projects/buskoi.md",
  raw: `---
id: 01M6AF00000000000000000201
type: Project
title: BusKoi
repo: https://github.com/nadiakarim/buskoi
links: {live: "https://buskoi.example.org"}
sources: [{resource: "https://github.com/nadiakarim/buskoi"}, {resource: "chat:nadia 2026-11-02"}]
---
`,
};

it("follows an address in a field, says where it goes, and changes it from its pencil", async () => {
  const { client } = tab(BUSKOI, IELTS_2025);
  const ui = () => (
    <FieldForm
      fields={fieldsOf(parseNote(client.working(BUSKOI.id) ?? "").data, null)}
      client={client}
      noteId={BUSKOI.id}
      manifest={null}
      schema
      disabled={false}
    />
  );
  await using screen = await render(ui());
  const repo = screen.getByRole("link", { name: "nadiakarim/buskoi" }).first();
  await expect.element(repo).toHaveAttribute("href", "https://github.com/nadiakarim/buskoi");
  await expect.element(repo).toHaveAttribute("rel", "noopener noreferrer");
  await expect.element(screen.getByRole("link", { name: /^buskoi\.example\.org/ })).toBeVisible();
  await expect.element(screen.getByText("Chat: nadia 2026-11-02")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "buskoi" })).not.toBeInTheDocument();

  await userEvent.hover(repo);
  await vi.waitFor(() =>
    expect(document.querySelector(".link-peek")?.textContent).toContain("Code on GitHub"),
  );

  await screen.getByRole("button", { name: "Edit Repo" }).click();
  const box = screen.getByRole("textbox", { name: "Repo" });
  await expect.element(box).toHaveFocus();
  await box.fill("https://github.com/nadiakarim/buskoi-app");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(client.working(BUSKOI.id)).toContain("repo: https://github.com/nadiakarim/buskoi-app"),
  );
  box.element().blur();
  await screen.rerender(ui());
  await expect.element(screen.getByRole("link", { name: "nadiakarim/buskoi-app" })).toBeVisible();
});
