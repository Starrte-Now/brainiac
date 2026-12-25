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
      const quote = `<blockquote data-alert="${kind.toLowerCase()}"${open}`;
      return marker.endsWith("</p>") ? quote : `${quote}<p${paragraph}>`;
    }),
};

/** Safe to put on a page: Words drops raw HTML and any URL that could run a script. */
export function markdownHtml(text: string, { pageOf, id }: { readonly pageOf: PageOf; readonly id: string }) {
  const renderer = createHtmlRenderer({
    components: COMPONENTS,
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
