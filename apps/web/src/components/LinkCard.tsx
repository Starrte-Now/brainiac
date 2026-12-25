import {
  Article,
  Briefcase,
  CheckCircle,
  Circle,
  Certificate,
  EnvelopeSimple,
  Exam,
  FacebookLogo,
  FigmaLogo,
  FolderSimple,
  GithubLogo,
  GitlabLogo,
  Globe,
  GoogleDriveLogo,
  GraduationCap,
  IdentificationCard,
  InstagramLogo,
  LinkBreak,
  LinkedinLogo,
  LinkSimple,
  MediumLogo,
  Note,
  NotionLogo,
  PaperPlaneTilt,
  RedditLogo,
  StackOverflowLogo,
  Trophy,
  User,
  XLogo,
  YoutubeLogo,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { HoverCard, HoverCardContent } from "@ui-sdk/react/hover-card";
import { createElement } from "react";

import { fileIcon } from "../icons.ts";
import { fileFacts } from "../linked.ts";
import type { Linked } from "../linked.ts";
import { plainLine } from "../names.ts";
import { Thumb } from "./Thumb.tsx";

const NOTES: ReadonlyMap<string, Icon> = new Map([
  ["Education", GraduationCap],
  ["Test Score", Exam],
  ["Role", Briefcase],
  ["Paper", Article],
  ["Project", FolderSimple],
  ["Application", PaperPlaneTilt],
  ["Award", Trophy],
  ["Certificate", Certificate],
  ["Profile", IdentificationCard],
  ["Person", User],
  ["Link", LinkSimple],
]);

/** Drawn from the app's own set, so a site never hears that a link to it was read. */
const SITES: ReadonlyMap<string, Icon> = new Map([
  ["github.com", GithubLogo],
  ["gitlab.com", GitlabLogo],
  ["linkedin.com", LinkedinLogo],
  ["youtube.com", YoutubeLogo],
  ["youtu.be", YoutubeLogo],
  ["x.com", XLogo],
  ["twitter.com", XLogo],
  ["figma.com", FigmaLogo],
  ["notion.so", NotionLogo],
  ["drive.google.com", GoogleDriveLogo],
  ["docs.google.com", GoogleDriveLogo],
  ["scholar.google.com", GraduationCap],
  ["orcid.org", IdentificationCard],
  ["doi.org", Article],
  ["arxiv.org", Article],
  ["medium.com", MediumLogo],
  ["reddit.com", RedditLogo],
  ["stackoverflow.com", StackOverflowLogo],
  ["facebook.com", FacebookLogo],
  ["instagram.com", InstagramLogo],
]);

/** A site's own part, such as gist.github.com, has the site's icon. */
function siteIcon(host: string): Icon {
  for (let at = host; at.includes("."); at = at.slice(at.indexOf(".") + 1)) {
    const icon = SITES.get(at);
    if (icon) return icon;
  }
  return Globe;
}

function iconOf(linked: Linked): Icon {
  if (linked.kind === "site")
    return linked.saved?.gone ? LinkBreak : linked.what === "Email" ? EnvelopeSimple : siteIcon(linked.host);
  if (linked.file) return fileIcon(linked.file.mime);
  return linked.kind === "note" ? (NOTES.get(linked.type) ?? Note) : Note;
}

const isGone = (linked: Linked) => linked.kind === "site" && linked.saved?.gone === true;

const Glyph = ({ linked }: { readonly linked: Linked }) =>
  createElement(iconOf(linked), { "aria-hidden": true });

export function LinkIcon({ linked }: { readonly linked: Linked }) {
  return (
    <span className="link-icon" data-gone={isGone(linked) || undefined}>
      <Glyph linked={linked} />
    </span>
  );
}

function Checked({ yes }: { readonly yes: boolean }) {
  return yes ? (
    <>
      <CheckCircle className="yes" weight="fill" aria-hidden />
      You checked it
    </>
  ) : (
    <>
      <Circle aria-hidden />
      Not checked yet
    </>
  );
}

function Meta({ linked }: { readonly linked: Linked }) {
  if (linked.kind === "site") {
    const { host, saved } = linked;
    const day = saved?.checked && plainLine(saved.checked);
    if (saved?.gone) return <>{day ? `Gone when checked ${day}` : "Gone"}</>;
    return <>{day ? `${host}, saved ${day}` : host}</>;
  }
  if (linked.file) return <>{fileFacts(linked.file)}</>;
  if (linked.kind === "note" && linked.checked !== undefined) return <Checked yes={linked.checked} />;
  return linked.kind === "note" ? <>{linked.type}</> : null;
}

/** A link with a line to itself: what it goes to, before anyone opens it. */
export function LinkCard({ linked, label }: { readonly linked: Linked; readonly label: string }) {
  const title = linked.kind === "site" ? (linked.saved?.title ?? label) : linked.title;
  const detail = linked.kind === "site" ? linked.saved?.excerpt : linked.detail;
  return (
    <>
      {linked.kind !== "site" && linked.file ? (
        <Thumb file={linked.file} />
      ) : (
        <span className="link-tile" data-gone={isGone(linked) || undefined}>
          <Glyph linked={linked} />
        </span>
      )}
      <span className="link-words">
        <b>{title}</b>
        {detail && <span>{detail}</span>}
        <small data-gone={isGone(linked) || undefined}>
          <Meta linked={linked} />
        </small>
      </span>
      {linked.kind === "note" && linked.value !== undefined && <strong>{linked.value}</strong>}
    </>
  );
}

/** What a link goes to, while it's pointed at. */
export function LinkPeek({
  linked,
  also,
  anchor,
  onClose,
}: {
  readonly linked: Linked;
  /** Other notes that hold the same address. */
  readonly also: ReadonlyArray<string>;
  readonly anchor: Element;
  readonly onClose: () => void;
}) {
  const saved = linked.kind === "site" ? linked.saved : undefined;
  return (
    <HoverCard open onOpenChange={(open) => !open && onClose()}>
      <HoverCardContent
        anchor={anchor}
        align="start"
        sideOffset={8}
        collisionPadding={12}
        className="link-peek index-card"
        data-theme="white"
      >
        <p>
          <Glyph linked={linked} />
          {linked.kind === "note" ? linked.type : linked.kind === "file" ? "File" : linked.what}
        </p>
        <h2>{linked.kind === "site" ? (saved?.title ?? linked.name) : linked.title}</h2>
        {linked.kind === "note" && linked.value !== undefined && <strong>{linked.value}</strong>}
        {saved?.excerpt && <span className="link-excerpt">{saved.excerpt}</span>}
        {linked.kind === "note" && linked.facts.length > 0 && (
          <dl>
            {linked.facts.map(({ name, value }) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {also.length > 0 && (
          <dl>
            <div>
              <dt>Also in</dt>
              <dd>{also.join(", ")}</dd>
            </div>
          </dl>
        )}
        <footer>
          {/* The name leaves parts of the address out, so all of it is here to check before anyone goes. */}
          {linked.kind === "site" && !saved ? <span>{linked.address}</span> : <Meta linked={linked} />}
        </footer>
      </HoverCardContent>
    </HoverCard>
  );
}
