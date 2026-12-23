/** How X counts and charges a post. Shared by the runtime and the card a person approves. */
export const xLimits = { length: 280, posts: 10, pictures: 4, pictureBytes: 5 * 1024 * 1024 };
export const xPrices = { post: 0.015, linked: 0.2 };

const domains =
  'com|net|org|io|ai|app|dev|co|me|so|xyz|info|biz|tech|pl|de|uk|fr|es|it|nl|eu|us|ca|in|jp|gg|tv|sh|to|ly|fm|cc|cloud|design|blog|site|online|store|shop|page|link';
const address = new RegExp(
  `https?://[^\\s]+|(?<![\\p{L}\\p{N}_@.#$-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${domains})(?![\\p{L}\\p{N}_-])(?:/[^\\s]*)?`,
  'giu',
);
const pictograph = /\p{Emoji_Presentation}|\p{Regional_Indicator}|\uFE0F|\u20E3/u;
const single = (code: number) =>
  code <= 4351 ||
  (code >= 8192 && code <= 8205) ||
  (code >= 8208 && code <= 8223) ||
  (code >= 8242 && code <= 8247);

function links(text: string): { at: number; size: number }[] {
  return [...text.matchAll(address)].map((found) => ({
    at: found.index,
    size: found[0].replace(/[.,:;!?'")\]]+$/, '').length,
  }));
}

function weigh(text: string): number {
  let total = 0;
  for (const { segment } of new Intl.Segmenter().segment(text))
    if (pictograph.test(segment)) total += 2;
    else for (const letter of segment) total += single(letter.codePointAt(0)!) ? 1 : 2;
  return total;
}

export function xLength(value: string): number {
  const text = value.normalize('NFC');
  let total = 0;
  let from = 0;
  for (const { at, size } of links(text)) {
    total += weigh(text.slice(from, at)) + 23;
    from = at + size;
  }
  return total + weigh(text.slice(from));
}

export const xHasLink = (text: string): boolean => links(text.normalize('NFC')).length > 0;
export const xMentions = (text: string): boolean => /(?<![\p{L}\p{N}_])[@＠]\w{1,15}/u.test(text);
export const xPrice = (text: string): number => (xHasLink(text) ? xPrices.linked : xPrices.post);
export const xCost = (parts: readonly string[]): number =>
  Math.round(parts.reduce((total, part) => total + xPrice(part), 0) * 1000) / 1000;
export const dollars = (value: number): string =>
  '$' + value.toFixed(Math.round(value * 1000) % 10 ? 3 : 2);
