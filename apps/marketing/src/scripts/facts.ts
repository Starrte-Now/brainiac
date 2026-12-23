/** The fictional fixture student's record (fixtures/nadia), as search shows it on the page. */
export interface Fact {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly value: string;
  /** Other words that should find it. */
  readonly words: string;
  readonly source?: { readonly paper: string; readonly line: string };
}

export const FACTS: ReadonlyArray<Fact> = [
  {
    id: "cgpa",
    name: "CGPA",
    detail: "BSc Computer Science",
    value: "3.82",
    words: "grade gpa marks northvale university degree",
    source: { paper: "transcript", line: "cgpa" },
  },
  {
    id: "overall",
    name: "IELTS overall",
    detail: "November 2026",
    value: "8.0",
    words: "english test score band",
    source: { paper: "ielts", line: "overall" },
  },
  {
    id: "writing",
    name: "IELTS writing",
    detail: "November 2026",
    value: "7.0",
    words: "english test score band",
    source: { paper: "ielts", line: "writing" },
  },
  {
    id: "listening",
    name: "IELTS listening",
    detail: "November 2026",
    value: "8.5",
    words: "english test score band",
    source: { paper: "ielts", line: "listening" },
  },
  {
    id: "intern",
    name: "Software Engineering Intern",
    detail: "Acme Robotics",
    value: "Jul to Sep 2025",
    words: "job role internship work experience",
    source: { paper: "offer", line: "term" },
  },
  {
    id: "paper",
    name: "NER for Low-Resource Swahili News",
    detail: "Paper, 2026",
    value: "First author",
    words: "publication research thesis named entity recognition",
    source: { paper: "paper", line: "author" },
  },
  {
    id: "referee",
    name: "Dr Amara Okafor",
    detail: "Northvale University",
    value: "Referee",
    words: "recommendation letter supervisor reference",
  },
  {
    id: "deadline",
    name: "TUM MSc Informatics",
    detail: "Winter 2027",
    value: "31 May 2027",
    words: "application deadline due munich masters",
  },
  {
    id: "passport",
    name: "Passport number",
    detail: "Fills with your passkey",
    value: "ends 526",
    words: "id identity travel",
    source: { paper: "passport", line: "number" },
  },
];

/** Every typed word must appear somewhere in the fact, as it must in the app's own search box. */
export function find(query: string, limit = 3): ReadonlyArray<Fact> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return FACTS.filter((fact) => {
    const text = `${fact.name} ${fact.detail} ${fact.value} ${fact.words}`.toLowerCase();
    return words.every((word) => text.includes(word));
  }).slice(0, limit);
}
