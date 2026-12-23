// Loaded only when a presentation or a canvas is opened. See kinds.ts.
import { decodeScene, type Scene } from '@maxelle/core';
import { openScene } from './scene/index.js';

export class SceneWriter {
  readonly kind = 'scene';
  readonly place = document.createElement('div');
  #scene: Scene;
  readonly #editor: ReturnType<typeof openScene>;

  constructor(data: Uint8Array, kind: Scene['kind'], events: { changed(): void }) {
    this.#scene = decodeScene(new TextDecoder().decode(data), kind);
    this.place.className = 'scene-doc';
    this.#editor = openScene(this.place, this.#scene, {
      onChange: (scene) => {
        this.#scene = scene;
        events.changed();
      },
      image: () => Promise.reject(new Error('Pictures are not ready yet.')),
      addImage: () => Promise.reject(new Error('Pictures are not ready yet.')),
    });
  }
  async ready(): Promise<void> {}
  text(): string {
    return JSON.stringify(this.#scene);
  }
  mark(_ids: ReadonlySet<string>): void {}
  async save(): Promise<Uint8Array> {
    return new TextEncoder().encode(this.text());
  }
  close(): void {
    this.#editor.destroy();
  }
}
