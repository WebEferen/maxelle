/**
 * A document with pictures, readers or a link to its original travels as one content: a line that
 * says what is in it, then the file, then the pictures. Any other document travels as its file.
 */
export interface BundleHeader {
  access?: 'all' | string[];
  anonymised?: true;
  source?: string;
  /** Bytes of the document file itself. */
  main: number;
  images: { id: string; name: string; size: number }[];
}
export const bundleMagic = 'maxelle-document-1\n';

export const bundleHead = (header: BundleHeader): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(bundleMagic + JSON.stringify(header) + '\n');

export function isBundle(start: Uint8Array): boolean {
  return new TextDecoder().decode(start.subarray(0, bundleMagic.length)) === bundleMagic;
}

/** Undefined for a content that is just the file. */
export function readBundle(content: Uint8Array) {
  if (!isBundle(content)) return undefined;
  const broken = () => new Error('This document could not be read.');
  const end = content.indexOf(10, bundleMagic.length);
  if (end < 0) throw broken();
  const header = JSON.parse(
    new TextDecoder().decode(content.subarray(bundleMagic.length, end)),
  ) as BundleHeader;
  let at = end + 1;
  const take = (size: unknown) => {
    if (!Number.isSafeInteger(size) || (size as number) < 0) throw broken();
    if (at + (size as number) > content.length) throw broken();
    return content.subarray(at, (at += size as number));
  };
  const main = take(header.main);
  if (!Array.isArray(header.images)) throw broken();
  const images = header.images.map(({ id, name, size }) => {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) || typeof name !== 'string')
      throw broken();
    return { id, name, data: take(size) };
  });
  const { access, anonymised, source } = header;
  const readers =
    access === 'all' || (Array.isArray(access) && access.every((id) => typeof id === 'string'));
  return {
    main,
    images,
    ...(readers ? { access } : {}),
    ...(anonymised === true ? { anonymised } : {}),
    ...(typeof source === 'string' ? { source } : {}),
  };
}
