import { Markdown } from "@kipi/render";
import { useRouter } from "@tanstack/react-router";

import type { CompanyRecord } from "../companies.ts";
import { companyPageAt, pageAt } from "../links.ts";
import { useRecord } from "../record.ts";

/** Markdown as it reads, with its links to other notes and files opening them here. */
export function NoteText({
  text,
  from,
  company,
}: {
  readonly text: string;
  /** Where the text is kept, which its links are written from. Without it, they name nothing. */
  readonly from: string | undefined;
  /** The company whose record it's in, when it isn't the person's own. */
  readonly company?: CompanyRecord | undefined;
}) {
  const router = useRouter();
  const { client, files } = useRecord();
  const pageOf = (link: string) => {
    if (from === undefined) return undefined;
    if (company) return companyPageAt(company, from, link);
    return client && pageAt(client, files, from, link);
  };
  return <Markdown text={text} pageOf={pageOf} open={(page) => router.history.push(page)} />;
}
