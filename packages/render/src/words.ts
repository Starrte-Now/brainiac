import { createHtmlRenderer } from "@pierre/words/html";

/** The app's own page for a link that names no site, or undefined when nothing here is at it. */
export type PageOf = (link: string) => string | undefined;

const HAS_SCHEME = /^[a-z][a-z\d+.-]*:/i;
/** A link that leaves the app: neither a page of its own nor a place on this one. */
const LEAVES = /^<a (?=[^>]* href="(?![/#]))/;
const ALERT =
  /^<blockquote([^>]*>\s*)<p([^>]*)>\[!(note|tip|important|warning|caution)\](?:<\/p>|(?:<br[^>]*>)?\n)/i;

const COMPONENTS = {
  a: (html: string) => html.replace(LEAVES, '<a target="_blank" rel="noopener noreferrer nofollow" '),
  blockquote: (html: string) =>
    html.replace(ALERT, (marker, open: string, paragraph: string, kind: string) => {
      const name = kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();
      const quote = `<blockquote data-alert="${kind.toLowerCase()}"${open}<p class="alert-name">${name}</p>`;
      return marker.endsWith("</p>") ? quote : `${quote}<p${paragraph}>`;
    }),
};

/** A picture's description in its place. Words has escaped it already. */
const described = (html: string) => / alt="([^"]*)"/.exec(html)?.[1] ?? "";

interface MarkdownOptions {
  readonly pageOf: PageOf;
  readonly images: boolean;
  /** Sets this text's footnotes apart from any other's on the page. */
  readonly id: string;
}

/** Safe to put on a page: Words drops raw HTML and any URL that could run a script. */
export function markdownHtml(text: string, { pageOf, images, id }: MarkdownOptions): string {
  const renderer = createHtmlRenderer({
    components: images ? COMPONENTS : { ...COMPONENTS, img: described },
    controls: false,
    idPrefix: `${id}-`,
    lineNumbers: false,
    math: true,
    urlTransform: (url, key) =>
      key === "src" || url.startsWith("#") || HAS_SCHEME.test(url) ? url : pageOf(url),
  });
  try {
    return renderer.render(text, false).html;
  } finally {
    renderer.dispose();
  }
}
