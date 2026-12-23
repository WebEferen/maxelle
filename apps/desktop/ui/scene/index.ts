// Presentations and canvases. Loaded only when one is opened or shown.
import { pageSvg, type Page, type Scene } from '@maxelle/core';
import { measureText } from './fonts.js';

export { openScene, type SceneHandle, type SceneOptions } from './editor.js';
export { loadSceneFonts, measureText } from './fonts.js';
export { exportFormats, exportScene, type ExportFormat, type ExportedFile } from './export.js';
export { importPptx, type Imported } from './pptx-import.js';

/** A page as SVG text. Images are drawn when their data URLs are given. */
export const scenePicture = (
  scene: Scene,
  page: Page,
  images?: ReadonlyMap<string, string>,
): string =>
  pageSvg(page, { theme: scene.theme, measure: measureText, ...(images ? { images } : {}) });
