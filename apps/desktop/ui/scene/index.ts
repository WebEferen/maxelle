/** Placeholder for the editor of presentations and canvases, replaced by the real one. */
import type { Scene, ScenePage } from '@maxelle/core';
import { escapeText } from '@maxelle/design-system';

export interface SceneOptions {
  readOnly?: boolean;
  onChange(scene: Scene): void;
  image(id: string): Promise<Blob>;
  addImage(file: File): Promise<string>;
}
export interface SceneEditor {
  set(scene: Scene, changedIds?: readonly string[]): void;
  get(): Scene;
  select(ids: readonly string[]): void;
  print(on: boolean): void;
  destroy(): void;
}

export const scenePicture = (_scene: Scene, page: ScenePage): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Number(page.width)} ${Number(page.height)}"><rect width="100%" height="100%" fill="${escapeText(page.background)}"/>${page.items
    .map(
      (item) =>
        `<text x="${Number(item.x)}" y="${Number(item.y) + 48}" font-size="48" fill="#ececec">${escapeText(item.text)}</text>`,
    )
    .join('')}</svg>`;

export function openScene(host: HTMLElement, scene: Scene, _options: SceneOptions): SceneEditor {
  let current = scene;
  const draw = () => {
    host.innerHTML = `<p class="scene-soon">This editor is not ready yet.</p>${scenePicture(current, current.pages[0]!)}`;
  };
  draw();
  return {
    set(next) {
      current = next;
      draw();
    },
    get: () => current,
    select() {},
    print() {},
    destroy: () => host.replaceChildren(),
  };
}
