import { expect, it } from "vite-plus/test";

import { readTestReport, readTranscript } from "./reading.ts";

it("reads a transcript's own words, and the page the grade is on", () => {
  const first =
    "Northvale University\nOfficial Transcript of Academic Record\nStudent: Nadia Karim   Programme: BSc Computer Science\nAdmitted: September 2019   Completed: June 2023\n";
  expect(readTranscript([first, "Cumulative GPA: 3.82 on a scale of 4.00\n"])).toEqual({
    page: 2,
    values: {
      degree: "BSc Computer Science",
      institution: "Northvale University",
      end: "2023-06",
      cgpa: "3.82",
      scale: "4.00",
    },
  });
  // The university is in the logo, a picture, so it's asked for.
  expect(readTranscript(["Programme: BSc Computer Science. Completed: June 2023.\n"]).values).toEqual({
    degree: "BSc Computer Science",
    end: "2023-06",
  });
  expect(readTranscript(["CGPA 8,5 / 10"]).values).toEqual({ cgpa: "8.5", scale: "10" });
});

it("leaves out what a page doesn't say, and never takes one course's grade for the whole", () => {
  expect(readTranscript(["CSE 101  Introduction to Programming  3.0  A\nTerm GPA 3.10\n"]).values).toEqual(
    {},
  );
  expect(readTestReport([""]).values).toEqual({});
});

it("reads a test report's overall band and its day", () => {
  const report =
    "IELTS Test Report Form\nAcademic\nTest Date 02/NOV/2026\nListening 8.5\nOverall Band Score 8.0";
  expect(readTestReport([report]).values).toEqual({
    test: "ielts-academic",
    overall: "8.0",
    date: "2026-11-02",
  });
});
