import { useState } from "react";
import { parseNote, Refusal } from "@kipi/core";
import { beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../test/render.tsx";
import { IELTS_2026, manifest, tab } from "../test/tab.ts";
import { FieldForm } from "./components/FieldForm.tsx";
import { Feedback } from "./components/Feedback.tsx";
import { fieldsOf } from "./fields.ts";
import { timed, viewed, watch } from "./usage.ts";

/** Every body this tab sent, and whether the record still wants usage events. */
const sent: Array<{ readonly path: string; readonly body: string }> = [];
let sharing = true;

beforeEach(() => {
  sent.length = 0;
  sharing = true;
  localStorage.clear();
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    sent.push({ path, body: typeof init.body === "string" ? init.body : "" });
    return Promise.resolve(Response.json({ on: sharing }));
  });
  // The watcher's waits, which a test moves through itself.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  watch();
  viewed("/");
  return async () => {
    // The tab outlives a test, so nothing may stay queued behind a timer that never fires.
    await events();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});

/** Lets a click's wait and the batch after it go, and gives the events sent so far. */
const Batch = Refusal.$.type({
  events: Refusal.$.type({ name: "string", data: { "[string]": "string | number | boolean" } }).array(),
});
async function events() {
  await vi.advanceTimersByTimeAsync(12_000);
  return sent
    .filter(({ path }) => path === "/api/usage")
    .flatMap(({ body }) => Batch.assert(JSON.parse(body)).events);
}

it("says what was pressed and what did nothing, and never what the person typed or their note says", async () => {
  const { client } = tab(IELTS_2026);
  await using screen = await render(
    <>
      <a className="note-row" href="#nowhere" onClick={(event) => event.preventDefault()}>
        IELTS, November 2026
      </a>
      <FieldForm
        fields={fieldsOf(parseNote(client.working(IELTS_2026.id) ?? "").data, manifest)}
        client={client}
        noteId={IELTS_2026.id}
        manifest={manifest}
        schema
        disabled={false}
      />
    </>,
  );
  await userEvent.click(screen.getByText("IELTS, November 2026"));
  const dead = await events();
  expect(dead.find(({ name }) => name === "dead")?.data["at"]).toContain("a.note-row");

  const overall = screen.getByRole("textbox", { name: /^Overall/ });
  await userEvent.fill(overall, "eight and a half");
  await userEvent.tab();
  const all = await events();
  expect(all.map(({ name }) => name)).toContain("click");
  const words = sent.map(({ body }) => body).join("\n");
  for (const said of ["IELTS", "November", "eight", "half", IELTS_2026.id]) expect(words).not.toContain(said);
});

/** Opened by the offer itself here. The corner opens it on a page. */
function Asks() {
  const [open, setOpen] = useState(false);
  return <Feedback open={open} onOpenChange={setOpen} />;
}

it("asks what went wrong after a form is left half done, once a day, and sends the answer", async () => {
  const form = (
    <form className="secret-form">
      <input aria-label="Number" />
    </form>
  );
  await using screen = await render(
    <>
      {form}
      <Asks />
    </>,
  );
  const home = location.href;
  onTestFinished(() => history.replaceState(null, "", home));
  const leave = async (to: string) => {
    await userEvent.fill(screen.getByRole("textbox", { name: "Number" }), "123");
    await screen.rerender(<Asks />);
    history.replaceState(null, "", to);
    viewed(to);
    return events();
  };
  const left = (await leave("/files")).find(({ name }) => name === "abandon");
  expect(left?.data).toMatchObject({ form: "form.secret-form", page: "/" });

  await userEvent.click(page.getByRole("button", { name: "Tell us" }));
  await userEvent.fill(page.getByRole("textbox", { name: "What got in the way" }), "Where does this go?");
  // By keyboard: without the site's styles the dialog sits under its own backdrop.
  await userEvent.keyboard("{Tab}{Tab}{Tab}{Enter}");
  await expect.element(page.getByRole("heading", { name: "Sent. Thank you." })).toBeVisible();
  const message = sent.find(({ path }) => path === "/api/feedback");
  expect(JSON.parse(message?.body ?? "{}")).toMatchObject({ text: "Where does this go?", page: "/files" });
  await userEvent.keyboard("{Escape}");

  await screen.rerender(
    <>
      {form}
      <Asks />
    </>,
  );
  expect((await leave("/review")).filter(({ name }) => name === "abandon")).toHaveLength(2);
  await expect.element(page.getByText("Did something get in your way?")).not.toBeInTheDocument();
});

const region = (said: string) => (
  <div role="alert" className="region">
    {said}
  </div>
);

it("counts an error once it says something, not the empty region toasts are read out from", async () => {
  await using screen = await render(region(""));
  expect((await events()).filter(({ name }) => name === "alert")).toEqual([]);
  await screen.rerender(region("Couldn't save the IELTS score."));
  expect((await events()).filter(({ name }) => name === "alert").map(({ data }) => data["at"])).toEqual([
    "div.region",
  ]);
});

it("counts quick clicks over and over, except on buttons made for them", async () => {
  await using screen = await render(
    <>
      <button type="button" className="stuck">
        Stuck
      </button>
      <div data-repeats>
        <button type="button">Next card</button>
      </div>
    </>,
  );
  for (const name of ["Stuck", "Next card"])
    for (let press = 0; press < 4; press++) await userEvent.click(screen.getByRole("button", { name }));
  const rage = (await events()).filter(({ name }) => name === "rage");
  expect(rage.map(({ data }) => data["at"])).toEqual(["button.stuck"]);
});

it("counts a request nothing answered, but not one the person cut off by leaving", async () => {
  const cutOff = timed("/api/notes", "GET", () => Promise.reject(new TypeError("Failed to fetch")));
  await expect(cutOff).rejects.toThrow("Failed to fetch");
  // Leaving sends what is known so far. The page is gone after that, and its waits with it.
  dispatchEvent(new PageTransitionEvent("pagehide"));
  expect(sent.map(({ body }) => body).join("")).not.toContain("/api/notes");
  const stayed = (await events()).filter(({ name }) => name === "request");
  expect(stayed.map(({ data }) => data)).toMatchObject([{ path: "/api/notes", method: "GET", status: 0 }]);
});

it("stops for good once the record says the person turned it off", async () => {
  sharing = false;
  await using screen = await render(<button type="button">Press</button>);
  await userEvent.click(screen.getByRole("button", { name: "Press" }));
  await events();
  sent.length = 0;
  await userEvent.click(screen.getByRole("button", { name: "Press" }));
  expect(await events()).toEqual([]);
  expect(sent).toEqual([]);
});
