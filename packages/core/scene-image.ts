/** Where a picture lies inside its item: what is seen of it, and how large the whole of it is. */
import { turn, type Box, type ImageItem, type ItemPatch } from './scene.js';

export type Crop = [left: number, top: number, right: number, bottom: number];
export const uncropped: Crop = [0, 0, 0, 0];

export interface ImageFrame {
  /** The part of the item's box the picture fills. */
  visible: Box;
  /** Where all of the picture would lie, cut parts included. Both in the item's own places. */
  source: Box;
}

export function imageFrame(item: ImageItem): ImageFrame {
  const [left, top, right, bottom] = item.crop ?? uncropped;
  const [across, down] = [1 - left - right, 1 - top - bottom];
  let visible = { x: 0, y: 0, width: item.width, height: item.height };
  let region = visible;
  if (item.fit && item.ratio) {
    const shape = (item.ratio * across) / down;
    const wide =
      item.fit === 'fill'
        ? Math.max(item.width, item.height * shape)
        : Math.min(item.width, item.height * shape);
    const tall = wide / shape;
    region = {
      x: (item.width - wide) / 2,
      y: (item.height - tall) / 2,
      width: wide,
      height: tall,
    };
    if (item.fit === 'fit') visible = region;
  }
  const source = {
    x: region.x - (left * region.width) / across,
    y: region.y - (top * region.height) / down,
    width: region.width / across,
    height: region.height / down,
  };
  return { visible, source };
}

/**
 * The patch that makes the item show a window of its picture, the picture itself staying where it
 * is. The window is given in the item's own places and cannot leave the picture.
 */
export function cropTo(item: ImageItem, window: Box): ItemPatch {
  const { source } = imageFrame(item);
  const width = Math.max(8, Math.min(window.width, source.width));
  const height = Math.max(8, Math.min(window.height, source.height));
  const x = Math.max(source.x, Math.min(window.x, source.x + source.width - width));
  const y = Math.max(source.y, Math.min(window.y, source.y + source.height - height));
  const share = (value: number) => Math.max(0, Math.round(value * 1e5) / 1e5);
  const centre = turn(
    x + width / 2 - item.width / 2,
    y + height / 2 - item.height / 2,
    item.rotation,
  );
  return {
    x: item.x + item.width / 2 + centre.x - width / 2,
    y: item.y + item.height / 2 + centre.y - height / 2,
    width,
    height,
    fit: 'fill',
    ratio: item.ratio ?? source.width / source.height,
    crop: [
      share((x - source.x) / source.width),
      share((y - source.y) / source.height),
      share((source.x + source.width - x - width) / source.width),
      share((source.y + source.height - y - height) / source.height),
    ],
  };
}
