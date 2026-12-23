/** Placeholder for the data of presentations and canvases, replaced by the real scene module. */
export interface SceneItem {
  id: string;
  type: 'text';
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  text: string;
}
export interface ScenePage {
  id: string;
  name: string;
  width: number;
  height: number;
  background: string;
  notes?: string;
  items: SceneItem[];
}
export interface Scene {
  version: 1;
  kind: 'slides' | 'canvas';
  pages: ScenePage[];
}

export const emptyScene = (kind: Scene['kind']): Scene => ({
  version: 1,
  kind,
  pages: [{ id: 'p1', name: 'Page 1', width: 1280, height: 720, background: '#1d1d1d', items: [] }],
});

export function decodeScene(text: string, kind: Scene['kind']): Scene {
  try {
    const value = JSON.parse(text) as Scene;
    if (value.version === 1 && Array.isArray(value.pages) && value.pages.length) return value;
  } catch {
    /* An empty page stands for what cannot be read. */
  }
  return emptyScene(kind);
}

export const sceneText = (scene: Scene): string =>
  scene.pages
    .flatMap((page) => [...page.items.map((item) => item.text ?? ''), page.notes ?? ''])
    .filter(Boolean)
    .join('\n\n');
