// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vite-plus/test";

import { fillPage } from "./fill.ts";

const HERE = location.href;
const LOGIN = [
  { field: "Username", value: "nadia.karim" },
  { field: "Password", value: "nadia-PORTAL-canary-4471" },
];

const page = (html: string) => {
  document.body.innerHTML = html;
};
const valueOf = (selector: string) => document.querySelector<HTMLInputElement>(selector)?.value;

afterEach(() => page(""));

describe("fillPage", () => {
  it("finds fields by label, name or id, fires input and change, and submits nothing", () => {
    page(`
      <form id="login">
        <label for="u">Username *</label><input id="u" name="user">
        <input name="Password" type="password">
        <select id="term"><option value="ws">Winter semester</option><option value="ss">Summer semester</option></select>
        <button type="submit">Sign in</button>
      </form>`);
    const events: Array<string> = [];
    let submitted = false;
    document.querySelector("#u")?.addEventListener("input", () => events.push("input"));
    document.querySelector("#u")?.addEventListener("change", () => events.push("change"));
    document.querySelector("form")?.addEventListener("submit", () => (submitted = true));

    const done = fillPage([...LOGIN, { field: "term", value: "Summer semester" }], HERE);

    expect(done).toEqual({ filled: ["Username", "Password", "term"], missing: [] });
    expect(valueOf("#u")).toBe("nadia.karim");
    expect(valueOf("[name=Password]")).toBe("nadia-PORTAL-canary-4471");
    expect(valueOf("#term")).toBe("ss");
    expect(events).toEqual(["input", "change"]);
    expect(submitted).toBe(false);
  });

  it("fills only the form that holds the fields, not a search box with the same label", () => {
    page(`
      <form id="search"><label>Username <input id="find"></label></form>
      <form id="login">
        <label>Username <input id="u"></label>
        <label>Password <input id="p" type="password"></label>
      </form>`);
    expect(fillPage(LOGIN, HERE)).toEqual({ filled: ["Username", "Password"], missing: [] });
    expect(valueOf("#find")).toBe("");
    expect(valueOf("#u")).toBe("nadia.karim");
  });

  it("fills nothing when two forms fit as well as each other", () => {
    page(`
      <form><label>Username <input id="a"></label><label>Password <input id="b"></label></form>
      <form><label>Username <input id="c"></label><label>Password <input id="d"></label></form>`);
    expect(fillPage(LOGIN, HERE)).toMatchObject({ refused: expect.stringMatching(/Two forms/) });
    expect(["#a", "#b", "#c", "#d"].map(valueOf)).toEqual(["", "", "", ""]);
  });

  it("names what it couldn't place: a field the page lacks, or two by the same name", () => {
    page(`
      <form>
        <label>Username <input id="u"></label>
        <input name="Password" id="p1"><input name="Password" id="p2">
        <input type="hidden" name="Passport">
      </form>`);
    const done = fillPage([...LOGIN, { field: "Passport", value: "X" }], HERE);
    expect(done).toEqual({ filled: ["Username"], missing: ["Password", "Passport"] });
    expect([valueOf("#p1"), valueOf("#p2")]).toEqual(["", ""]);
  });

  it("answers a question asked by radio buttons, by its legend and the choice's label", () => {
    page(`
      <form>
        <fieldset><legend>Do you need a visa? *</legend>
          <label><input type="radio" name="visa" value="1"> Yes</label>
          <label><input type="radio" name="visa" value="0"> No</label>
        </fieldset>
        <div role="radiogroup" aria-labelledby="q"><p id="q">Sex</p>
          <input type="radio" name="sex" value="F" id="f"><label for="f">female</label>
          <input type="radio" name="sex" value="M" id="m"><label for="m">male</label>
        </div>
      </form>`);
    let heard = 0;
    document.querySelector("form")?.addEventListener("change", () => heard++);
    const done = fillPage(
      [
        { field: "Do you need a visa?", value: "Yes" },
        { field: "sex", value: "female" },
      ],
      HERE,
    );
    expect(done).toEqual({ filled: ["Do you need a visa?", "sex"], missing: [] });
    expect([...document.querySelectorAll<HTMLInputElement>(":checked")].map((el) => el.value)).toEqual([
      "1",
      "F",
    ]);
    expect(heard).toBe(2);
    expect(fillPage([{ field: "Sex", value: "unknown" }], HERE)).toEqual({ filled: [], missing: ["Sex"] });
    expect(document.querySelector<HTMLInputElement>("#f")?.checked).toBe(true);
  });

  it("ticks and unticks a checkbox, and leaves one it can't read an answer for", () => {
    page(`<form>
      <label><input type="checkbox" id="a"> I work full time</label>
      <label><input type="checkbox" id="b" checked> Send me news</label>
      <label><input type="checkbox" id="c"> I agree to the terms</label></form>`);
    const done = fillPage(
      [
        { field: "I work full time", value: "Yes" },
        { field: "Send me news", value: "no" },
        { field: "I agree to the terms", value: "maybe" },
      ],
      HERE,
    );
    expect(done).toEqual({ filled: ["I work full time", "Send me news"], missing: ["I agree to the terms"] });
    expect(["#a", "#b", "#c"].map((id) => document.querySelector<HTMLInputElement>(id)?.checked)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("gives a date box the date it was asked for, and never one whose day and month could swap", () => {
    page(`<form>
      <label>Born <input type="date" id="a"></label><label>Issued <input type="date" id="b"></label>
      <label>From <input type="date" id="c" value="2020-01-01"></label><label>Since <input type="month" id="d"></label></form>`);
    const done = fillPage(
      [
        { field: "Born", value: "14/03/2001" },
        { field: "Issued", value: "02.11.2026" },
        { field: "From", value: "02/11/2026" },
        { field: "Since", value: "11/2025" },
      ],
      HERE,
    );
    expect(done).toEqual({ filled: ["Born", "Issued", "Since"], missing: ["From"] });
    expect(["#a", "#b", "#c", "#d"].map(valueOf)).toEqual([
      "2001-03-14",
      "2026-11-02",
      "2020-01-01",
      "2025-11",
    ]);
  });

  it("puts nothing into a page that moved after the click, even on the same site", () => {
    page(`<form><label>Username <input id="u"></label><label>Password <input id="p"></label></form>`);
    for (const pressed of ["https://campus.tum.de/apply", new URL("/other-page", HERE).href])
      expect(fillPage(LOGIN, pressed)).toMatchObject({ refused: expect.stringMatching(/moved/) });
    expect(valueOf("#p")).toBe("");
    expect(fillPage(LOGIN, `${HERE.split("#")[0]}#step-2`)).toMatchObject({
      filled: ["Username", "Password"],
    });
  });
});
