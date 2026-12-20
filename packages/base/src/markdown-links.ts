import { nextFence } from "@kipi/core";

export const MARKDOWN_LINK =
  /(\]\((?:<)?)(?:([^<>#\r\n]+?\.md)((?:#[^<>#\r\n]*)?>)|([^()<>\s#]+?\.md)((?:#[^()<>\s]*)?))((?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^)\r\n]*\)))?\))/gi;

export function decodeLink(link: string): string {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
}

export function mapProseSpans(body: string, onProse: (text: string) => string): string {
  let fence: { readonly char: string; readonly length: number } | undefined;
  return body
    .split("\n")
    .map((line) => {
      const next = nextFence(line, fence);
      if (next !== fence) {
        fence = next;
        return line;
      }
      if (fence) return line;
      let out = "";
      let plainStart = 0;
      for (let i = 0; i < line.length;) {
        if (line[i] !== "`") {
          i++;
          continue;
        }
        let ticks = 0;
        while (line[i + ticks] === "`") ticks++;
        const close = line.indexOf("`".repeat(ticks), i + ticks);
        if (close < 0) {
          i += ticks;
          continue;
        }
        out += onProse(line.slice(plainStart, i));
        out += line.slice(i, close + ticks);
        i = close + ticks;
        plainStart = i;
      }
      return out + onProse(line.slice(plainStart));
    })
    .join("\n");
}

export function markdownLinksIn(body: string): Array<string> {
  const links: Array<string> = [];
  mapProseSpans(body, (segment) => {
    for (const match of segment.matchAll(MARKDOWN_LINK)) {
      const path = match[2] ?? match[4] ?? "";
      if (path) links.push(decodeLink(path));
    }
    return segment;
  });
  return links;
}
