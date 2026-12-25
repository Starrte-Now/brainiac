import { expect, it } from "vite-plus/test";

import { FIXTURE_LINKEDIN, linkedinOutput, treg } from "../../test/treg.ts";
import { readProfile } from "./profiles.ts";

const CODE = "kipi-fixture1";
const TOKEN = "treg-test-token";
const down: Parameters<typeof readProfile>[2] = () => Promise.reject(new Error("offline"));

it("reads a LinkedIn profile by its link through treg, capped in cost, and keeps the contract's fields", async () => {
  const { web, asked } = treg({
    "treg.linkedin.user.profile": { output: linkedinOutput(CODE), raw: {}, _treg: { served_by: "fixture" } },
  });
  const seen = await readProfile(
    { site: "linkedin", url: "https://linkedin.com/in/kipi-fixture-nadia/?trk=share", code: CODE },
    TOKEN,
    web,
  );
  expect(seen).toEqual({
    says: {
      name: "Nadia Karim",
      headline: "BSc Computer Science student at Northvale",
      about: `I build NLP tools for Swahili. ${CODE}`,
      location: "Dhaka, Bangladesh",
    },
  });
  expect(asked).toEqual([
    {
      endpoint: "treg.linkedin.user.profile",
      body: { linkedin_url: FIXTURE_LINKEDIN },
      headers: { "content-type": "application/json", "x-treg-token": TOKEN, "x-treg-route-max-cost": "0.02" },
    },
  ]);
});

it("reads an X profile by its username, from a link or a handle", async () => {
  const { web, asked } = treg({
    "treg.x.user.profile": {
      output: { username: "fixture_nadia", name: "Nadia Karim", description: `NLP for Swahili. ${CODE}` },
    },
  });
  const work = { site: "x", code: CODE } as const;
  const says = { name: "Nadia Karim", about: `NLP for Swahili. ${CODE}` };
  expect(await readProfile({ ...work, url: "https://x.com/fixture_nadia" }, TOKEN, web)).toEqual({ says });
  expect(await readProfile({ ...work, url: "@fixture_nadia" }, TOKEN, web)).toEqual({ says });
  expect(asked.map((a) => a.body)).toEqual([{ username: "fixture_nadia" }, { username: "fixture_nadia" }]);
});

it("anything but a profile is unchecked, with why, and a link that isn't one asks nobody", async () => {
  const work = { site: "linkedin", url: FIXTURE_LINKEDIN, code: CODE } as const;
  const missed = treg();
  expect(await readProfile(work, TOKEN, missed.web)).toEqual({ unchecked: "it didn't show this profile" });
  expect(await readProfile(work, TOKEN, treg({ "treg.linkedin.user.profile": 403 }).web)).toEqual({
    unchecked: "the read was refused (403)",
  });
  expect(await readProfile(work, TOKEN, down)).toEqual({ unchecked: "it couldn't be reached" });

  const none = treg();
  expect(await readProfile({ ...work, url: "https://example.com/nadia" }, TOKEN, none.web)).toEqual({
    unchecked: "that isn't a LinkedIn profile link",
  });
  expect(await readProfile({ ...work, url: FIXTURE_LINKEDIN }, undefined, none.web)).toEqual({
    unchecked: "drift checks aren't set up here yet",
  });
  expect(none.asked).toEqual([]);
});

it("searches Google Scholar for each paper's title and keeps only a listing with the same title", async () => {
  const title = "Named Entity Recognition for Low-Resource Swahili News";
  const { web, asked } = treg({
    "serper.google.serp.scholar": {
      organic: [
        { title: "Named entity recognition for Swahili tweets", year: 2024 },
        { title: "Named Entity Recognition for Low-Resource Swahili News.", year: 2025, citedBy: 3 },
      ],
    },
  });
  const seen = await readProfile(
    {
      site: "scholar",
      url: "https://scholar.google.com/citations?user=fixture",
      papers: [{ id: "p1", title }],
    },
    TOKEN,
    web,
  );
  expect(seen).toEqual({ papers: { p1: { title, says: 2025 } } });
  expect(asked.map((a) => a.body)).toEqual([{ q: title }]);

  const nothing = treg({
    "serper.google.serp.scholar": { organic: [{ title: "Something else", year: 2025 }] },
  });
  const blocked = treg({ "serper.google.serp.scholar": 503 });
  const odd = treg({ "serper.google.serp.scholar": { message: "quota" } });
  const work = { site: "scholar", url: "u", papers: [{ id: "p1", title }] } as const;
  expect(await readProfile(work, TOKEN, odd.web)).toEqual({ papers: { p1: { title, says: "unchecked" } } });
  expect(await readProfile(work, TOKEN, nothing.web)).toEqual({ papers: { p1: { title, says: "missing" } } });
  expect(await readProfile(work, TOKEN, blocked.web)).toEqual({
    papers: { p1: { title, says: "unchecked" } },
  });
});

const PAPERS = [
  { id: "a", title: "Low-resource NER for Swahili", doi: "10.5555/AbC.1" },
  { id: "b", title: "Timetables without signal" },
  { id: "c", title: "Not there" },
];
const answering = (body: string, status = 200) => {
  const asked: Array<string> = [];
  const web: NonNullable<Parameters<typeof readProfile>[2]> = async (url) => {
    asked.push(url);
    return new Response(body, { status });
  };
  return { web, asked };
};

const value = (text: string) => ({ value: text });

it("reads ORCID's public record with no key: her name, biography, and which papers it lists", async () => {
  const { web, asked } = answering(
    JSON.stringify({
      person: {
        name: { "given-names": value("Nadia"), "family-name": value("Karim"), "credit-name": null },
        biography: { content: "NLP for Swahili." },
      },
      "activities-summary": {
        works: {
          group: [
            {
              "external-ids": {
                "external-id": [
                  { "external-id-type": "doi", "external-id-value": "https://doi.org/10.5555/abc.1" },
                ],
              },
              "work-summary": [{ title: { title: value("NER") } }],
            },
            {
              "external-ids": null,
              "work-summary": [{ title: { title: value("Timetables Without Signal.") } }],
            },
          ],
        },
      },
    }),
  );
  const work = { site: "orcid", url: "https://orcid.org/0000-0002-1825-0097/", papers: PAPERS } as const;
  expect(await readProfile(work, undefined, web)).toEqual({
    says: { name: "Nadia Karim", about: "NLP for Swahili." },
    papers: {
      a: { title: PAPERS[0]?.title, says: "listed" },
      b: { title: PAPERS[1]?.title, says: "listed" },
      c: { title: PAPERS[2]?.title, says: "missing" },
    },
  });
  expect(asked).toEqual(["https://pub.orcid.org/v3.0/0000-0002-1825-0097/record"]);
  expect(await readProfile({ ...work, url: "https://orcid.org/nadia" }, undefined, down)).toEqual({
    unchecked: "that isn't an ORCID link",
  });
  expect(await readProfile(work, undefined, answering("{}").web)).toEqual({
    unchecked: "the answer wasn't an ORCID record",
  });
  expect(await readProfile(work, undefined, answering("<html>").web)).toEqual({
    unchecked: "the answer couldn't be read",
  });
});

it("finds her values in a page's text however it is marked up, and never in its scripts", async () => {
  const html = `<html><head><title>Team</title><script>var hidden = "Robotics lead";</script></head><body>
    <h1>Nadia <span>Karim</span></h1><p>R&amp;D&nbsp;intern &#8212; Acme&#x2019;s <!-- Dhaka --><!-- Dhaka --!> fleet, since the summer of 2025.</p></body></html>`;
  const { web } = answering(html);
  const texts = { name: "Nadia Karim", headline: "R&D intern", about: "Robotics lead", location: "Dhaka" };
  const seen = await readProfile(
    { site: "page", url: "https://acme.example/team/nadia", texts, never: [] },
    undefined,
    web,
  );
  expect(seen).toEqual({
    shows: {
      name: { text: "Nadia Karim", there: true },
      headline: { text: "R&D intern", there: true },
      about: { text: "Robotics lead", there: false },
      location: { text: "Dhaka", there: false },
    },
    breaks: [],
  });
});

it("a page that is empty until its scripts run, or refuses, is unchecked and never drift", async () => {
  const work = {
    site: "page",
    url: "https://cv.example/nadia",
    texts: { name: "Nadia Karim" },
    never: [],
  } as const;
  const empty = answering('<div id="root"></div><script src="/app.js"></script>');
  expect(await readProfile(work, undefined, empty.web)).toEqual({
    unchecked: "it shows no text until its scripts run",
  });
  expect(await readProfile(work, undefined, answering("no", 403).web)).toEqual({
    unchecked: "the read was refused (403)",
  });
  expect(await readProfile(work, undefined, down)).toEqual({ unchecked: "it couldn't be reached" });
  expect(await readProfile({ ...work, url: "file:///etc/passwd" }, undefined, down)).toEqual({
    unchecked: "that isn't a web link",
  });
});

// Looking at each opening twice takes minutes at this size, long past the test's own limit.
it.each(["<!--", "<script>", "<a ", "</script", "&#", "<style></style"])(
  "reads a page once, though all of it but the start is %j",
  async (piece) => {
    const start = "<p>Nadia Karim, robotics intern at Acme since the summer of 2025</p>";
    const { web } = answering(start + piece.repeat(Math.ceil((2 * 1024 * 1024) / piece.length)));
    const texts = { name: "Nadia Karim" };
    expect(
      await readProfile({ site: "page", url: "https://acme.example/", texts, never: [] }, undefined, web),
    ).toEqual({ shows: { name: { text: "Nadia Karim", there: true } }, breaks: [] });
  },
);

it("names each of her rules a page breaks, unless what excuses the words stands near them", async () => {
  const far = "Built bus maps and small models for riders. ".repeat(12);
  const { web } = answering(
    `<p>Nadia is a Certified <b>Ethical</b> Hacker.</p><p>${far}</p><p>Certified Ethical Hacker program by Team Matrix, and a volunteer.</p>`,
  );
  const hacker = { say: "Certified Ethical Hacker", unless: "Team Matrix" };
  const never = [hacker, { say: "volunteer", unless: "Team Matrix" }, { say: "CEH" }];
  const work = { site: "page", url: "https://acme.example/", texts: {}, never } as const;
  expect(await readProfile(work, undefined, web)).toEqual({ shows: {}, breaks: [hacker] });
});
