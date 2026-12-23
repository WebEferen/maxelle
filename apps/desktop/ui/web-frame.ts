/**
 * A web page written by a person or an agent is hostile. Without scripts it is drawn in a frame
 * that runs nothing, under a policy that loads nothing.
 */
export const staticPolicy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";

const head = `<meta http-equiv="Content-Security-Policy" content="${staticPolicy}"><meta http-equiv="x-dns-prefetch-control" content="off">`;

/**
 * No policy stops WebKit from connecting ahead for a link element, so none may exist. Without
 * scripts only the markup itself or a frame written into an attribute can make one, and neither a
 * tag name nor an attribute name can be spelled with entities.
 */
export function staticPage(html: string): string {
  const inert = html
    .replace(/<(\/?)link(?=[\s/>]|$)/gi, '<$1x-link')
    .replace(/srcdoc(?=\s*=)/gi, 'x-srcdoc');
  const doctype = /^\s*<!doctype[^>]*>/i.exec(inert)?.[0] ?? '';
  return doctype + head + inert.slice(doctype.length);
}

/** The words a page shows, for search, previews and agents that read it as knowledge. */
export function webText(html: string): string {
  const entity: Readonly<Record<string, string>> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
  };
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|template|svg)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/<h([1-6])\b[^>]*>/gi, (_, level: string) => '\n\n' + '#'.repeat(Number(level)) + ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(?:p|div|h[1-6]|section|article|header|footer|table|ul|ol|title)>/gi, '\n\n')
    .replace(/<(?:br|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(\w+);/g, (all, name: string) => entity[name] ?? all)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
