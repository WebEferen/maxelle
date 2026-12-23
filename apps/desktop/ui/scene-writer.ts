// Loaded only when a presentation or a canvas is opened. See kinds.ts.
import { applySceneOps, parseScene, stringifyScene, type Scene, type SceneOp } from '@maxelle/core';
import { loadSceneFonts, measureText } from './scene/fonts.js';
import { openScene, type SceneHandle } from './scene/editor.js';

export interface ScenePictureStore {
  image(fileId: string): Promise<Blob>;
  addImage(file: File): Promise<string>;
}

export class SceneWriter {
  readonly kind = 'scene';
  readonly place = document.createElement('div');
  readonly #editor: SceneHandle;
  /** What an agent changed, marked until the person keeps it. */
  #marked = new Set<string>();
  readonly #events: { changed(): void };

  constructor(data: Uint8Array, events: ScenePictureStore & { changed(): void }) {
    this.#events = events;
    this.place.className = 'scene-doc';
    this.#editor = openScene(this.place, parseScene(new TextDecoder().decode(data)), {
      onChange: () => events.changed(),
      image: (id) => events.image(id),
      addImage: (file) => events.addImage(file),
    });
  }
  /** The fonts are needed before an agent measures its first line. */
  ready(): Promise<void> {
    return loadSceneFonts();
  }
  get scene(): Scene {
    return this.#editor.get();
  }
  text(): string {
    return stringifyScene(this.scene);
  }
  apply(ops: readonly SceneOp[]): { changed: number; skipped: string[] } {
    const { scene, changed, skipped } = applySceneOps(this.scene, ops, measureText);
    if (changed.length || stringifyScene(scene) !== this.text()) {
      for (const id of changed) this.#marked.add(id);
      this.#editor.set(scene, [...this.#marked]);
      this.#events.changed();
    }
    return { changed: changed.length, skipped };
  }
  takeBack(before: Scene): void {
    this.#marked.clear();
    this.#editor.set(before);
    this.#events.changed();
  }
  mark(ids: ReadonlySet<string>): void {
    if (!ids.size && !this.#marked.size) return;
    this.#marked = new Set(ids);
    this.#editor.set(this.scene, [...ids]);
  }
  print(on: boolean): void {
    this.#editor.print(on);
  }
  async save(): Promise<Uint8Array> {
    return new TextEncoder().encode(this.text());
  }
  close(): void {
    this.#editor.destroy();
  }
}
