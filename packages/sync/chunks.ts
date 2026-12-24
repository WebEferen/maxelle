/** How a document is cut before it is sealed. The service and the devices agree on it here. */
export const chunkBytes = 1024 * 1024;
/** The nonce and the tag that sealing adds to each chunk. */
export const chunkExtra = 28;
export const documentBytes = 50 * 1024 * 1024;

export const chunksOf = (size: number): number => Math.max(1, Math.ceil(size / chunkBytes));
export const sealedSize = (size: number): number => size + chunksOf(size) * chunkExtra;
