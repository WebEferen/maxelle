// The editor of presentations and canvases. It draws into its host and owns nothing outside it.
import {
  addItems,
  addPage,
  align,
  gather,
  groupItems,
  regroup,
  ungroupItems,
  units,
  wholeUnits,
  allHave,
  linesHeight,
  safeLink,
  sceneLimits,
  spliceRuns,
  styleRuns,
  withoutStyle,
  type RunStyle,
  around,
  blankPage,
  chartFromRows,
  parseRows,
  bounds,
  changeItems,
  changePage,
  copyPage,
  decodeItem,
  decodeScene,
  fitText,
  framePresets,
  freeFrameX,
  idMaker,
  itemBody,
  itemTransform,
  layoutItems,
  layouts,
  movePage,
  pageSvg,
  removeItems,
  removePage,
  reorderItems,
  resolveColor,
  snap,
  snapLines,
  textHeight,
  textPadding,
  bulletIndent,
  themes,
  turn,
  turnTogether,
  wrapText,
  xml,
  type Alignment,
  type Box,
  type ImageItem,
  cropTo,
  imageFrame,
  uncropped,
  type Item,
  type ItemPatch,
  type LayoutName,
  type Order,
  type Page,
  type Scene,
  type ShapeKind,
  type SvgOptions,
  type TextItem,
  type ThemeName,
} from '@maxelle/core';
import { dataUrl, loadSceneFonts, measureText } from './fonts.js';
import { openMenu, type Choice } from './menu.js';
import { readRange, readText, selectRange, showText } from './rich.js';
import { drawn, itemLabel, layersView, propertiesView, wordsView } from './panel.js';
import { present } from './present.js';

export interface SceneOptions {
  readOnly?: boolean;
  onChange(scene: Scene): void;
  image(id: string): Promise<Blob>;
  addImage(file: File): Promise<string>;
}
export interface SceneHandle {
  set(scene: Scene, changedIds?: readonly string[]): void;
  get(): Scene;
  select(ids: readonly string[]): void;
  print(on: boolean): void;
  destroy(): void;
}

type Point = { x: number; y: number };
type Drag =
  | { kind: 'pan'; from: Point; pan: Point }
  | { kind: 'marquee'; from: Point; to: Point; kept: Set<string> }
  | {
      kind: 'move';
      from: Point;
      items: Item[];
      box: Box;
      lines: { x: number[]; y: number[] };
      moved: boolean;
    }
  | {
      kind: 'resize';
      from: Point;
      items: Item[];
      box: Box;
      hx: number;
      hy: number;
      lines: { x: number[]; y: number[] };
    }
  | { kind: 'rotate'; item: Item; start: number }
  | { kind: 'turn-all'; items: Item[]; middle: Point; start: number }
  /** An edge of what is seen of a picture, or with no edge the picture under it. */
  | { kind: 'crop'; from: Point; item: ImageItem; hx: number; hy: number }
  | { kind: 'end'; item: Item; tip: 0 | 1; lines: { x: number[]; y: number[] } }
  | { kind: 'frame'; from: Point; page: Page; moved: boolean };

const least = 0.05;
const most = 8;
const history = 200;
const marker = 'maxelle-items:';
const command = (event: { metaKey: boolean; ctrlKey: boolean }) => event.metaKey || event.ctrlKey;

const tool = (action: string, label: string, inner: string, text = '') =>
  `<button type="button" class="scn-tool${text ? ' scn-wide' : ''}" data-act="${action}" aria-label="${label}" title="${label}">${inner}${text ? `<span>${text}</span>` : ''}</button>`;
const menuTool = (action: string, label: string, inner: string, text: string) =>
  `<button type="button" class="scn-tool scn-wide" data-menu="${action}" aria-label="${label}" title="${label}" aria-haspopup="menu" aria-expanded="false">${inner}<span>${text}</span></button>`;

export function openScene(host: HTMLElement, first: Scene, options: SceneOptions): SceneHandle {
  return new SceneEditor(host, first, options);
}

class SceneEditor implements SceneHandle {
  #scene: Scene;
  readonly #options: SceneOptions;
  readonly #root = document.createElement('div');
  #pageId: string;
  #selected = new Set<string>();
  /** The groups stepped into, the outermost first. Selecting happens among their parts. */
  #entered: string[] = [];
  /** The picture being cropped. */
  #cropping: string | undefined;
  readonly #ghost: HTMLImageElement;
  #changed = new Set<string>();
  #past: Scene[] = [];
  #future: Scene[] = [];
  #burst = { tag: '', at: 0 };
  #zoom = 1;
  #pan: Point = { x: 0, y: 0 };
  #fitted = true;
  #drag: Drag | undefined;
  /** Items as they look while the pointer still holds them. */
  #preview = new Map<string, Item>();
  #frameAt: Point | undefined;
  #guides: { x?: number; y?: number } = {};
  #nodes = new Map<string, SVGGElement>();
  #images = new Map<string, string>();
  /** What the drawing was made of, so a change redraws only the items it touched. */
  #drawn = { shape: '', items: new Map<string, Item>() };
  #later: ReturnType<typeof setTimeout> | undefined;
  #asked = new Set<string>();
  #thumbs = new WeakMap<Page, string>();
  #clip: Item[] = [];
  #pasted = 0;
  /** The text being written: as it was, and as it is now with its styles. */
  #editing:
    | { id: string; before: TextItem; draft: TextItem; made: boolean; range: [number, number] }
    | undefined;
  #space = false;
  #frame = 0;
  #pointer: PointerEvent | undefined;
  #endShow: (() => void) | undefined;
  readonly #observer: ResizeObserver;
  readonly #stage: HTMLElement;
  readonly #world: SVGGElement;
  readonly #over: SVGSVGElement;
  readonly #type: HTMLElement;
  readonly #props: HTMLElement;
  readonly #layers: HTMLElement;
  readonly #strip: HTMLElement;
  readonly #notes: HTMLTextAreaElement | null;
  readonly #live: HTMLElement;

  constructor(host: HTMLElement, first: Scene, options: SceneOptions) {
    this.#scene = decodeScene(first);
    this.#options = options;
    this.#pageId = this.#scene.pages[0]!.id;
    const slides = this.#scene.kind === 'slides';
    const readOnly = !!options.readOnly;
    const root = this.#root;
    root.className = 'scn';
    root.dataset.kind = this.#scene.kind;
    if (readOnly) root.dataset.readonly = '';
    const pages = slides ? 'Slides' : 'Frames';
    root.innerHTML =
      `<div class="scn-tools" role="toolbar" aria-label="${slides ? 'Presentation' : 'Canvas'} tools">` +
      (readOnly
        ? ''
        : tool('undo', 'Undo', drawn('M9 7 4 12l5 5M4 12h10a5 5 0 0 1 0 10h-2')) +
          tool('redo', 'Redo', drawn('m15 7 5 5-5 5M20 12H10a5 5 0 0 0 0 10h2')) +
          '<i></i>' +
          tool('text', 'Add text', drawn('M5 6V4h14v2M12 4v16M9 20h6'), 'Text') +
          menuTool(
            'shape',
            'Add a shape',
            drawn('M4 4h9v9H4zM16 21a5 5 0 1 1 0-10 5 5 0 0 1 0 10z'),
            'Shape',
          ) +
          tool(
            'image',
            'Add an image',
            drawn('M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9h.01'),
            'Image',
          ) +
          '<i></i>' +
          menuTool(
            'page',
            slides ? 'New slide' : 'New frame',
            drawn('M12 5v14M5 12h14'),
            slides ? 'Slide' : 'Frame',
          ) +
          menuTool(
            'theme',
            'Theme',
            drawn(
              'M12 3a9 9 0 1 0 0 18c2 0 1-3 3-3h3a3 3 0 0 0 3-3c0-7-4-12-9-12zM8 10h.01M12 7h.01M16 10h.01',
            ),
            'Theme',
          )) +
      '<span class="scn-space"></span>' +
      tool('zoom-out', 'Zoom out', drawn('M5 12h14')) +
      `<button type="button" class="scn-tool scn-zoom" data-act="fit" title="Fit on screen"></button>` +
      tool('zoom-in', 'Zoom in', drawn('M12 5v14M5 12h14')) +
      (slides ? tool('present', 'Present', drawn('M7 5v14l12-7z'), 'Present') : '') +
      '</div><div class="scn-body">' +
      `<nav class="scn-pages" aria-label="${pages}"><ol></ol>` +
      (readOnly
        ? ''
        : `<div class="scn-page-tools" role="group" aria-label="${slides ? 'This slide' : 'This frame'}">` +
          tool('page-up', 'Move earlier', drawn('M12 19V6M7 11l5-5 5 5')) +
          tool('page-down', 'Move later', drawn('M12 5v13M7 13l5 5 5-5')) +
          tool(
            'page-copy',
            slides ? 'Duplicate slide' : 'Duplicate frame',
            drawn('M5 5h14v14H5zM12 9v6M9 12h6'),
          ) +
          tool(
            'page-remove',
            slides ? 'Delete slide' : 'Delete frame',
            drawn('M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13'),
          ) +
          '</div>') +
      '</nav>' +
      `<div class="scn-stage" tabindex="0" role="group" aria-describedby="scn-help">` +
      '<svg class="scn-view" aria-hidden="true"><g></g></svg><img class="scn-ghost" alt="" hidden><svg class="scn-over" aria-hidden="true"></svg>' +
      '<div class="scn-type" hidden contenteditable="plaintext-only" role="textbox" aria-multiline="true" aria-label="Text of the item" spellcheck="true"></div>' +
      '<p class="sr-only" id="scn-help">Tab moves through items, arrows move them, Enter edits text, Delete removes. The list of items beside this area does the same.</p></div>' +
      '<aside class="scn-side" aria-label="Settings"><div class="scn-props"></div><h2 id="scn-items">Items</h2><ul class="scn-layers" role="listbox" aria-multiselectable="true" aria-labelledby="scn-items"></ul></aside>' +
      '</div>' +
      (slides
        ? `<textarea class="scn-notes" aria-label="Speaker notes" placeholder="Speaker notes" maxlength="10000"${readOnly ? ' readonly' : ''}></textarea>`
        : '') +
      '<input type="file" class="scn-file" accept="image/png,image/jpeg,image/gif,image/webp" hidden>' +
      '<p class="sr-only" role="status"></p>';
    host.append(root);
    const find = <E extends Element>(selector: string) =>
      root.querySelector<E & HTMLElement>(selector)!;
    this.#stage = find('.scn-stage');
    this.#world = root.querySelector<SVGGElement>('.scn-view g')!;
    this.#over = root.querySelector<SVGSVGElement>('.scn-over')!;
    this.#type = find('.scn-type');
    this.#ghost = find<HTMLImageElement>('.scn-ghost');
    this.#props = find('.scn-props');
    this.#layers = find('.scn-layers');
    this.#strip = find('.scn-pages ol');
    this.#notes = root.querySelector('.scn-notes');
    this.#live = find('[role="status"]');
    this.#listen();
    this.#observer = new ResizeObserver(() => {
      if (this.#fitted) this.#fit();
      else this.#view();
    });
    this.#observer.observe(this.#stage);
    this.#render();
    this.#fit();
    void loadSceneFonts().then(() => {
      if (!root.isConnected) return;
      this.#thumbs = new WeakMap();
      this.#render();
    });
  }

  readonly #selectionMoved = () => {
    const range = this.#editing && readRange(this.#type);
    if (!range) return;
    this.#editing!.range = range;
    this.#pressed();
  };

  get(): Scene {
    return this.#scene;
  }
  set(scene: Scene, changedIds: readonly string[] = []): void {
    const next = decodeScene(scene);
    if (this.#drag) this.#drawn.shape = '';
    this.#drag = undefined;
    this.#preview.clear();
    this.#guides = {};
    // Only the marks change when the scene is the same, which is no step to undo.
    if (JSON.stringify(next) !== JSON.stringify(this.#scene)) {
      this.#past.push(this.#scene);
      if (this.#past.length > history) this.#past.shift();
      this.#future = [];
    }
    this.#burst.tag = '';
    this.#scene = next;
    // Words being written into an item that is gone have no place left.
    const writing = this.#editing?.id;
    if (writing && !next.pages.some((page) => page.items.some(({ id }) => id === writing))) {
      this.#editing = undefined;
      this.#type.hidden = true;
    }
    this.#changed = new Set(changedIds);
    // The page with the first change comes into view, unless the person is writing.
    const touched = next.pages.find(
      (page) => this.#changed.has(page.id) || page.items.some(({ id }) => this.#changed.has(id)),
    );
    if (touched && !this.#editing) this.#pageId = touched.id;
    this.#render();
    if (this.#fitted) this.#fit();
  }
  select(ids: readonly string[]): void {
    const page = this.#scene.pages.find((entry) => entry.items.some(({ id }) => ids.includes(id)));
    if (page) this.#pageId = page.id;
    this.#entered = [];
    this.#selected = new Set(this.#whole(ids));
    this.#render();
  }
  print(on: boolean): void {
    this.#root.toggleAttribute('data-print', on);
    this.#overlay();
  }
  destroy(): void {
    this.#finishText();
    this.#endShow?.();
    this.#observer.disconnect();
    document.removeEventListener('selectionchange', this.#selectionMoved);
    cancelAnimationFrame(this.#frame);
    clearTimeout(this.#later);
    this.#root.remove();
  }

  get #page(): Page {
    return this.#scene.pages.find(({ id }) => id === this.#pageId) ?? this.#scene.pages[0]!;
  }
  get #items(): Item[] {
    return this.#page.items.filter(({ id }) => this.#selected.has(id));
  }
  get #look(): SvgOptions {
    return { theme: this.#scene.theme, measure: measureText, images: this.#images };
  }
  get #canvas(): boolean {
    return this.#scene.kind === 'canvas';
  }
  #origin(page: Page): Point {
    if (!this.#canvas) return { x: 0, y: 0 };
    if (this.#frameAt && page.id === this.#pageId) return this.#frameAt;
    return { x: page.x ?? 0, y: page.y ?? 0 };
  }

  /** Every change of the person goes through here. Changes with one tag in a row are one step. */
  #commit(next: Scene, tag = ''): void {
    if (this.#options.readOnly || next === this.#scene) return;
    const now = Date.now();
    if (!tag || tag !== this.#burst.tag || now - this.#burst.at > 900) {
      this.#past.push(this.#scene);
      if (this.#past.length > history) this.#past.shift();
    }
    this.#burst = { tag, at: now };
    this.#future = [];
    this.#scene = next;
    this.#changed.clear();
    this.#render();
    this.#options.onChange(next);
  }
  #step(from: Scene[], to: Scene[], word: string): void {
    if (this.#options.readOnly) return;
    this.#finishText();
    const next = from.pop();
    if (!next) return;
    to.push(this.#scene);
    this.#scene = next;
    this.#burst.tag = '';
    this.#changed.clear();
    this.#render();
    this.#options.onChange(next);
    this.#say(word);
  }
  #say(text: string): void {
    this.#live.textContent = text;
  }

  #render(): void {
    const page = this.#page;
    this.#pageId = page.id;
    const here = new Set(page.items.map(({ id }) => id));
    for (const id of this.#selected) if (!here.has(id)) this.#selected.delete(id);
    // A group that is gone cannot be stood in.
    while (
      this.#entered.length &&
      !page.items.some((item) => this.#entered.every((group, i) => item.groups?.[i] === group))
    )
      this.#entered.pop();
    this.#selected = new Set(this.#whole(this.#selected));
    this.#askImages();
    this.#draw();
    this.#view();
    this.#pagesSoon();
    this.#panel();
    if (this.#notes && document.activeElement !== this.#notes) this.#notes.value = page.notes ?? '';
    const index = this.#scene.pages.indexOf(page);
    this.#stage.setAttribute(
      'aria-label',
      this.#canvas
        ? `Canvas, frame ${page.name}`
        : `Slide ${index + 1} of ${this.#scene.pages.length}`,
    );
  }
  #askImages(): void {
    for (const page of this.#scene.pages)
      for (const item of page.items) {
        if (item.type !== 'image' || this.#images.has(item.file) || this.#asked.has(item.file))
          continue;
        this.#asked.add(item.file);
        this.#options
          .image(item.file)
          .then(dataUrl)
          .then((url) => this.#gotImage(item.file, url))
          // The place of a picture that is gone stays marked.
          .catch(() => {});
      }
  }
  #gotImage(file: string, url: string): void {
    this.#images.set(file, url);
    if (!this.#root.isConnected) return;
    this.#thumbs = new WeakMap();
    this.#draw();
    this.#pagesView();
  }

  #draw(): void {
    const look = this.#look;
    const shown = this.#canvas ? this.#scene.pages : [this.#page];
    const shape = JSON.stringify([
      this.#scene.theme,
      this.#images.size,
      shown.map(({ items, notes: _, name: _name, ...page }) => [page, items.map(({ id }) => id)]),
    ]);
    if (shape === this.#drawn.shape && !this.#frameAt) {
      for (const page of shown)
        for (const item of page.items)
          if (this.#drawn.items.get(item.id) !== item) this.#redraw(item, look);
    } else {
      this.#world.innerHTML = shown
        .map((page) => {
          const { x, y } = this.#origin(page);
          const background = resolveColor(page.background, this.#scene.theme);
          return (
            `<g data-page="${page.id}" transform="translate(${x} ${y})">` +
            `<rect class="scn-paper" width="${page.width}" height="${page.height}" fill="${background === 'none' ? 'transparent' : background}"/>` +
            page.items
              .map(
                (item) =>
                  `<g data-item="${item.id}" transform="${itemTransform(item)}" opacity="${item.opacity ?? 1}">${this.#body(item, look)}</g>`,
              )
              .join('') +
            '</g>'
          );
        })
        .join('');
      this.#nodes = new Map(
        [...this.#world.querySelectorAll<SVGGElement>('[data-item]')].map((node) => [
          node.dataset.item!,
          node,
        ]),
      );
    }
    this.#drawn = {
      shape,
      items: new Map(shown.flatMap((page) => page.items.map((item) => [item.id, item]))),
    };
    if (this.#editing) this.#nodes.get(this.#editing.id)?.setAttribute('visibility', 'hidden');
  }
  #redraw(item: Item, look: SvgOptions): void {
    const node = this.#nodes.get(item.id);
    if (!node) return;
    node.setAttribute('transform', itemTransform(item));
    node.setAttribute('opacity', String(item.opacity ?? 1));
    node.innerHTML = this.#body(item, look);
  }
  #body(item: Item, look: SvgOptions): string {
    // Thin things get a wider place to be caught at.
    const height = Math.max(item.height, 16);
    const width = Math.max(item.width, 16);
    return (
      itemBody(item, look) +
      `<rect class="scn-hit" x="${(item.width - width) / 2}" y="${(item.height - height) / 2}" width="${width}" height="${height}"/>`
    );
  }
  /** Shows an item as it is being dragged, without drawing the rest again. */
  #show(item: Item, before: Item): void {
    this.#preview.set(item.id, item);
    const node = this.#nodes.get(item.id);
    if (!node) return;
    node.setAttribute('transform', itemTransform(item));
    if (item.width !== before.width || item.height !== before.height)
      node.innerHTML = this.#body(item, this.#look);
  }

  #view(): void {
    this.#world.setAttribute(
      'transform',
      `translate(${this.#pan.x} ${this.#pan.y}) scale(${this.#zoom})`,
    );
    this.#root.querySelector('.scn-zoom')!.textContent = `${Math.round(this.#zoom * 100)}%`;
    this.#root
      .querySelector('.scn-zoom')!
      .setAttribute('aria-label', `Zoom ${Math.round(this.#zoom * 100)} percent, fit on screen`);
    this.#overlay();
    this.#placeText();
  }
  #fit(): void {
    const { clientWidth: width, clientHeight: height } = this.#stage;
    if (!width || !height) return;
    const boxes = (this.#canvas ? this.#scene.pages : [this.#page]).map((page) => ({
      ...this.#origin(page),
      width: page.width,
      height: page.height,
    }));
    const all = around(boxes);
    const edge = width < 600 ? 16 : 40;
    const zoom = Math.min((width - 2 * edge) / all.width, (height - 2 * edge) / all.height);
    this.#zoom = Math.max(least, Math.min(this.#canvas ? 1 : most, zoom));
    this.#pan = {
      x: (width - all.width * this.#zoom) / 2 - all.x * this.#zoom,
      y: (height - all.height * this.#zoom) / 2 - all.y * this.#zoom,
    };
    this.#fitted = true;
    this.#view();
  }
  #zoomTo(zoom: number, at?: Point): void {
    const next = Math.max(least, Math.min(most, zoom));
    const middle = at ?? { x: this.#stage.clientWidth / 2, y: this.#stage.clientHeight / 2 };
    this.#pan = {
      x: middle.x - ((middle.x - this.#pan.x) / this.#zoom) * next,
      y: middle.y - ((middle.y - this.#pan.y) / this.#zoom) * next,
    };
    this.#zoom = next;
    this.#fitted = false;
    this.#view();
  }

  /** A point of the page on the screen of the stage. */
  #screen(page: Page, x: number, y: number): Point {
    const origin = this.#origin(page);
    return {
      x: (origin.x + x) * this.#zoom + this.#pan.x,
      y: (origin.y + y) * this.#zoom + this.#pan.y,
    };
  }
  #corners(page: Page, item: Box & { rotation?: number }): Point[] {
    const [cx, cy] = [item.x + item.width / 2, item.y + item.height / 2];
    return (
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ] as const
    ).map(([sx, sy]) => {
      const off = turn((sx * item.width) / 2, (sy * item.height) / 2, item.rotation ?? 0);
      return this.#screen(page, cx + off.x, cy + off.y);
    });
  }

  #overlay(): void {
    const page = this.#page;
    const printing = this.#root.hasAttribute('data-print');
    const points = (corners: Point[]) => corners.map(({ x, y }) => `${x},${y}`).join(' ');
    let svg = '';
    if (this.#canvas)
      for (const frame of this.#scene.pages) {
        const at = this.#screen(frame, 0, 0);
        svg += `<text class="scn-frame-name${frame.id === page.id ? ' is-on' : ''}" data-frame="${frame.id}" x="${at.x}" y="${at.y - 7}">${xml(frame.name)}</text>`;
      }
    if (printing) {
      this.#over.innerHTML = svg;
      this.#ghost.hidden = true;
      return;
    }
    const now = (item: Item) => this.#preview.get(item.id) ?? item;
    for (const item of page.items)
      if (this.#changed.has(item.id))
        svg += `<polygon class="scn-changed" points="${points(this.#corners(page, item))}"/>`;
    if (this.#entered.length) {
      const parts = page.items
        .map(now)
        .filter((item) => this.#entered.every((group, i) => item.groups?.[i] === group));
      if (parts.length)
        svg += `<polygon class="scn-entered" points="${points(this.#corners(page, around(parts.map(bounds))))}"/>`;
    }
    const picked = this.#items.map(now);
    for (const item of picked)
      svg += `<polygon class="scn-outline" points="${points(this.#corners(page, item))}"/>`;
    const handle = (at: Point, name: string, cursor: string) =>
      `<rect class="scn-handle" data-handle="${name}" x="${at.x - 5}" y="${at.y - 5}" width="10" height="10" rx="2" style="cursor:${cursor}"/>`;
    const [only] = picked;
    const cropped =
      this.#cropping && picked.length === 1 && only!.id === this.#cropping && only!.type === 'image'
        ? only
        : undefined;
    this.#showGhost(page, cropped);
    const editable = !this.#options.readOnly && !this.#editing && picked.length > 0 && !cropped;
    if (cropped) {
      const { visible } = imageFrame(cropped);
      const at = (hx: number, hy: number) => {
        const off = turn(
          visible.x + ((hx + 1) * visible.width) / 2 - cropped.width / 2,
          visible.y + ((hy + 1) * visible.height) / 2 - cropped.height / 2,
          cropped.rotation,
        );
        return this.#screen(
          page,
          cropped.x + cropped.width / 2 + off.x,
          cropped.y + cropped.height / 2 + off.y,
        );
      };
      for (const hy of [-1, 0, 1])
        for (const hx of [-1, 0, 1])
          if (hx || hy) svg += handle(at(hx, hy), `crop:${hx}:${hy}`, 'crosshair');
    } else if (
      editable &&
      picked.length === 1 &&
      only!.type === 'shape' &&
      (only!.shape === 'line' || only!.shape === 'arrow')
    ) {
      tips(only!).forEach((tip, index) => {
        svg += handle(this.#screen(page, tip.x, tip.y), `end:${index}`, 'move');
      });
    } else if (editable) {
      const box = picked.length === 1 ? only! : around(picked.map(bounds));
      const corners = this.#corners(page, box);
      if (picked.length > 1) svg += `<polygon class="scn-group" points="${points(corners)}"/>`;
      const mid = (a: number, b: number) => ({
        x: (corners[a]!.x + corners[b]!.x) / 2,
        y: (corners[a]!.y + corners[b]!.y) / 2,
      });
      const small = Math.min(box.width, box.height) * this.#zoom < 28;
      const spots: [number, number, Point, string][] = [
        [-1, -1, corners[0]!, 'nwse-resize'],
        [1, -1, corners[1]!, 'nesw-resize'],
        [1, 1, corners[2]!, 'nwse-resize'],
        [-1, 1, corners[3]!, 'nesw-resize'],
        ...(small
          ? []
          : ([
              [0, -1, mid(0, 1), 'ns-resize'],
              [1, 0, mid(1, 2), 'ew-resize'],
              [0, 1, mid(2, 3), 'ns-resize'],
              [-1, 0, mid(3, 0), 'ew-resize'],
            ] as [number, number, Point, string][])),
      ];
      for (const [hx, hy, at, cursor] of spots) svg += handle(at, `size:${hx}:${hy}`, cursor);
      {
        const top = mid(0, 1);
        const up = turn(0, -24, picked.length === 1 ? only!.rotation : 0);
        svg += `<line class="scn-stem" x1="${top.x}" y1="${top.y}" x2="${top.x + up.x}" y2="${top.y + up.y}"/><circle class="scn-handle" data-handle="turn" cx="${top.x + up.x}" cy="${top.y + up.y}" r="6"/>`;
      }
    }
    const { x, y } = this.#guides;
    if (x !== undefined) {
      const at = this.#screen(page, x, 0).x;
      svg += `<line class="scn-guide" x1="${at}" y1="0" x2="${at}" y2="${this.#stage.clientHeight}"/>`;
    }
    if (y !== undefined) {
      const at = this.#screen(page, 0, y).y;
      svg += `<line class="scn-guide" x1="0" y1="${at}" x2="${this.#stage.clientWidth}" y2="${at}"/>`;
    }
    if (this.#drag?.kind === 'marquee') {
      const { from, to } = this.#drag;
      svg += `<rect class="scn-marquee" x="${Math.min(from.x, to.x)}" y="${Math.min(from.y, to.y)}" width="${Math.abs(to.x - from.x)}" height="${Math.abs(to.y - from.y)}"/>`;
    }
    this.#over.innerHTML = svg;
  }

  /** Small pictures of big pages cost time, so they follow a moment after a change. */
  #pagesSoon(): void {
    const buttons = [...this.#strip.querySelectorAll<HTMLElement>('[data-go]')];
    const same =
      buttons.length === this.#scene.pages.length &&
      this.#scene.pages.every(
        (page, i) =>
          buttons[i]!.dataset.go === page.id &&
          buttons[i]!.getAttribute('aria-current') === String(page.id === this.#pageId),
      );
    clearTimeout(this.#later);
    if (same) this.#later = setTimeout(() => this.#pagesView(), 150);
    else this.#pagesView();
  }
  #pagesView(): void {
    const slides = !this.#canvas;
    const word = slides ? 'Slide' : 'Frame';
    const look = this.#look;
    const focused = (document.activeElement as HTMLElement | null)?.dataset.go;
    const html = this.#scene.pages
      .map((page, index) => {
        let thumb = this.#thumbs.get(page);
        if (!thumb || !thumb.startsWith(`<!--${this.#scene.theme}-->`)) {
          thumb = `<!--${this.#scene.theme}-->` + pageSvg(page, { ...look, ids: 'small-' });
          this.#thumbs.set(page, thumb);
        }
        const on = page.id === this.#pageId;
        const changed =
          this.#changed.has(page.id) || page.items.some(({ id }) => this.#changed.has(id));
        return `<li${changed ? ' data-changed' : ''}><span class="scn-number-of" aria-hidden="true">${index + 1}</span><span class="scn-thumb" aria-hidden="true">${thumb}</span><button type="button" data-go="${page.id}" tabindex="${on ? 0 : -1}" aria-current="${on}" aria-label="${word} ${index + 1}: ${xml(page.name)}${changed ? ', changed' : ''}"></button></li>`;
      })
      .join('');
    this.#strip.innerHTML = html;
    if (focused) this.#strip.querySelector<HTMLElement>(`[data-go="${focused}"]`)?.focus();
  }

  #panel(): void {
    const active = document.activeElement as HTMLElement | null;
    const layer = active?.dataset.layer;
    const field = active && this.#props.contains(active) ? selectorOf(active) : '';
    const page = this.#page;
    const editing = this.#editing;
    this.#props.innerHTML = this.#options.readOnly
      ? ''
      : editing
        ? wordsView(this.#scene, editing.draft, editing.range)
        : propertiesView(this.#scene, page, this.#items);
    const front =
      layer && this.#selected.size === 0
        ? layer
        : (this.#items.at(-1)?.id ?? page.items.at(-1)?.id ?? '');
    this.#layers.innerHTML = layersView(
      page,
      this.#selected,
      layer && page.items.some(({ id }) => id === layer) ? layer : front,
    );
    if (field) this.#props.querySelector<HTMLElement>(field)?.focus();
    if (layer) this.#layers.querySelector<HTMLElement>(`[data-layer="${layer}"]`)?.focus();
  }
  /** Draws what depends on the selection only. */
  #pick(ids: Iterable<string>): void {
    this.#selected = new Set(ids);
    if (this.#cropping && !this.#selected.has(this.#cropping)) this.#cropping = undefined;
    this.#panel();
    this.#overlay();
    const [item] = this.#items;
    this.#say(
      this.#selected.size > 1
        ? `${this.#selected.size} items selected`
        : item
          ? `${itemLabel(item)} selected`
          : 'Nothing selected',
    );
  }
  #go(pageId: string): void {
    this.#finishText();
    this.#pageId = pageId;
    this.#selected.clear();
    this.#entered = [];
    this.#render();
    if (!this.#canvas) return;
    // A frame out of sight is brought to the middle.
    const page = this.#page;
    const at = this.#screen(page, page.width / 2, page.height / 2);
    const { clientWidth, clientHeight } = this.#stage;
    if (at.x < 0 || at.y < 0 || at.x > clientWidth || at.y > clientHeight) {
      this.#pan = {
        x: this.#pan.x + clientWidth / 2 - at.x,
        y: this.#pan.y + clientHeight / 2 - at.y,
      };
      this.#fitted = false;
      this.#view();
    }
  }

  // Groups.
  /** The ids with all that moves together with them. */
  #whole(ids: Iterable<string>): string[] {
    return wholeUnits(this.#page.items, new Set(ids), this.#entered)
      .flat()
      .map(({ id }) => id);
  }
  /** What a click on this item takes, after leaving the groups it is not in. */
  #unit(id: string): string[] {
    const item = this.#page.items.find((entry) => entry.id === id);
    if (!item) return [];
    while (!this.#entered.every((group, depth) => item.groups?.[depth] === group))
      this.#entered.pop();
    return this.#whole([id]);
  }
  /** What a row of the list of layers stands for: an item, or a group. */
  #row(key: string): { path: string[]; ids: string[] } {
    const items = this.#page.items;
    const item = items.find(({ id }) => id === key);
    if (item) return { path: [...(item.groups ?? [])], ids: [key] };
    const members = items.filter(({ groups }) => groups?.includes(key));
    const groups = members[0]?.groups ?? [];
    return { path: groups.slice(0, groups.indexOf(key)), ids: members.map(({ id }) => id) };
  }
  #pickRows(keys: readonly string[]): void {
    const rows = keys.map((key) => this.#row(key));
    let path = rows[0]?.path ?? [];
    for (const row of rows) {
      let same = 0;
      while (same < path.length && path[same] === row.path[same]) same++;
      path = path.slice(0, same);
    }
    this.#entered = path;
    this.#pick(this.#whole(rows.flatMap((row) => row.ids)));
  }
  /** Steps into the group under this item. False where there is none. */
  #enter(id: string): boolean {
    const group = this.#page.items.find((entry) => entry.id === id)?.groups?.[this.#entered.length];
    if (!group) return false;
    this.#entered.push(group);
    this.#pick(this.#whole([id]));
    this.#say(`Inside a group. ${this.#selected.size} selected, Escape leaves`);
    return true;
  }
  #leave(): void {
    const group = this.#entered.pop()!;
    this.#pick(this.#row(group).ids);
    this.#say('Left the group');
  }
  #group(): void {
    if (this.#options.readOnly) return;
    const id = idMaker(this.#scene)('g');
    const next = groupItems(this.#scene, this.#pageId, this.#selected, id, this.#entered);
    if (next === this.#scene) return;
    this.#commit(next);
    this.#say('Grouped');
  }
  #ungroup(): void {
    if (this.#options.readOnly) return;
    const next = ungroupItems(this.#scene, this.#pageId, this.#selected, this.#entered);
    if (next === this.#scene) return;
    this.#commit(next);
    this.#say('Ungrouped');
  }
  /** Copies leave the groups around them behind. */
  #taken(): Item[] {
    const depth = this.#entered.length;
    return this.#items.map((item) => {
      const groups = item.groups?.slice(depth) ?? [];
      const next: Item = { ...item, groups };
      if (!groups.length) delete next.groups;
      return next;
    });
  }

  // Making and removing.
  #insert(items: Item[]): void {
    if (!items.length) return;
    this.#selected = new Set(items.map(({ id }) => id));
    const added = addItems(this.#scene, this.#pageId, items);
    // Parts added inside a group lie with the rest of it.
    this.#commit({
      ...added,
      pages: added.pages.map((page) =>
        page.id === this.#pageId ? { ...page, items: gather(page.items) } : page,
      ),
    });
  }
  get #scale(): number {
    const page = this.#page;
    return Math.min(page.width / 1280, page.height / 720);
  }
  #middle(width: number, height: number): Box {
    const page = this.#page;
    // Each new one lies a little aside, so it does not hide the one before.
    let off = 0;
    const x = Math.round((page.width - width) / 2);
    const y = Math.round((page.height - height) / 2);
    while (page.items.some((item) => item.x === x + off && item.y === y + off)) off += 24;
    return { x: x + off, y: y + off, width: Math.round(width), height: Math.round(height) };
  }
  #addText(value = 'Text'): void {
    this.#entered = [];
    const scale = this.#scale;
    const id = idMaker(this.#scene)('i');
    const base = decodeItem({
      id,
      type: 'text',
      text: value,
      ...this.#middle(560 * scale, 60 * scale),
      size: Math.max(8, Math.round(30 * scale)),
      font: themes[this.#scene.theme].body,
    }) as TextItem;
    this.#insert([fitText(base, measureText, base.size)]);
    if (value === 'Text') this.#write(id, true);
  }
  #addData(type: 'table' | 'chart'): void {
    this.#entered = [];
    const [item] = layoutItems(
      type,
      {},
      this.#page,
      this.#scene.theme,
      () => idMaker(this.#scene)('i'),
      measureText,
    ).slice(-1);
    this.#insert([{ ...item!, ...this.#middle(item!.width * 0.7, item!.height * 0.8) }]);
    this.#stage.focus();
  }
  #addShape(shape: ShapeKind): void {
    this.#entered = [];
    const scale = this.#scale;
    const open = shape === 'line' || shape === 'arrow';
    const item = decodeItem({
      id: idMaker(this.#scene)('i'),
      type: 'shape',
      shape,
      ...this.#middle(320 * scale, open ? 24 * scale : 200 * scale),
      radius: shape === 'rect' ? Math.round(12 * scale) : 0,
    })!;
    this.#insert([item]);
    this.#stage.focus();
  }
  async #addImage(file: File, at?: Point): Promise<void> {
    if (this.#options.readOnly || !/^image\/(png|jpe?g|gif|webp)$/.test(file.type)) {
      this.#say('Only PNG, JPEG, GIF and WebP images can be added.');
      return;
    }
    try {
      const url = await dataUrl(file);
      const picture = new Image();
      picture.src = url;
      await picture.decode();
      const id = await this.#options.addImage(file);
      if (!this.#root.isConnected) return;
      this.#images.set(id, url);
      this.#asked.add(id);
      const page = this.#page;
      const fit = Math.min(
        1,
        (page.width * 0.6) / picture.naturalWidth,
        (page.height * 0.6) / picture.naturalHeight,
      );
      const [width, height] = [picture.naturalWidth * fit, picture.naturalHeight * fit];
      const box = at
        ? { x: at.x - width / 2, y: at.y - height / 2, width, height }
        : this.#middle(width, height);
      const ratio = picture.naturalWidth / picture.naturalHeight;
      const made = { id: idMaker(this.#scene)('i'), type: 'image', file: id, ratio, fit: 'fill' };
      const item = decodeItem({ ...made, ...box });
      this.#entered = [];
      if (item) this.#insert([item]);
      this.#say('Image added');
    } catch {
      this.#say('This image could not be added.');
    }
  }
  #remove(): void {
    if (!this.#selected.size) return;
    const count = this.#selected.size;
    const ids = this.#selected;
    this.#selected = new Set();
    this.#commit(removeItems(this.#scene, this.#pageId, ids));
    this.#say(count > 1 ? `${count} items deleted` : 'Deleted');
  }
  #copies(items: readonly Item[], shift: number): Item[] {
    const next = idMaker(this.#scene);
    return regroup(items, () => next('g'), this.#entered).map((item) => ({
      ...item,
      id: next('i'),
      x: item.x + shift,
      y: item.y + shift,
    }));
  }
  #duplicate(): void {
    this.#insert(this.#copies(this.#taken(), 24));
  }
  #paste(items: readonly Item[]): void {
    const taken = items.some((item) =>
      this.#page.items.some((other) => other.x === item.x && other.y === item.y),
    );
    this.#insert(this.#copies(items, taken ? 24 * ++this.#pasted : 0));
  }
  #patch(patch: (item: Item) => ItemPatch, tag = ''): void {
    const patches = new Map(this.#items.map((item) => [item.id, patch(item)]));
    this.#commit(changeItems(this.#scene, this.#pageId, patches), tag);
  }
  #arrange(action: string): void {
    const page = this.#page;
    if (action.startsWith('align:')) {
      const whole = { x: 0, y: 0, width: page.width, height: page.height };
      const moves = align(this.#items, action.slice(6) as Alignment, whole, this.#entered);
      this.#commit(changeItems(this.#scene, page.id, moves));
    } else
      this.#commit(
        reorderItems(this.#scene, page.id, this.#selected, action as Order, this.#entered),
      );
  }

  #addPage(layout: LayoutName): void {
    const next = idMaker(this.#scene);
    const page = blankPage('slides', next('p'), layouts[layout]);
    page.items = layoutItems(layout, {}, page, this.#scene.theme, () => next('i'), measureText);
    const at = this.#scene.pages.indexOf(this.#page) + 1;
    this.#pageId = page.id;
    this.#selected.clear();
    this.#commit(addPage(this.#scene, page, at));
  }
  #addFrame(preset: (typeof framePresets)[number]): void {
    const id = idMaker(this.#scene)('p');
    const page: Page = {
      ...blankPage('canvas', id, `${preset.name} ${this.#scene.pages.length + 1}`),
      width: preset.width,
      height: preset.height,
      x: freeFrameX(this.#scene),
      y: this.#page.y ?? 0,
    };
    this.#pageId = id;
    this.#selected.clear();
    this.#commit(addPage(this.#scene, page));
    this.#fit();
  }
  #pageAction(action: 'copy' | 'remove' | 'up' | 'down'): void {
    const page = this.#page;
    const at = this.#scene.pages.indexOf(page);
    if (action === 'copy') {
      const made = copyPage(this.#scene, page.id);
      this.#pageId = made.id;
      this.#commit(made.scene);
    } else if (action === 'remove') {
      this.#pageId = (this.#scene.pages[at + 1] ?? this.#scene.pages[at - 1] ?? page).id;
      this.#commit(removePage(this.#scene, page.id));
    } else this.#commit(movePage(this.#scene, page.id, at + (action === 'up' ? -1 : 1)));
    if (!(document.activeElement as HTMLElement | null)?.dataset.act?.startsWith('page-'))
      this.#strip.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
  }

  // Cropping in place.
  #crop(id: string | undefined): void {
    const item = this.#page.items.find((entry) => entry.id === id);
    if (id && (this.#options.readOnly || item?.type !== 'image')) return;
    this.#cropping = id;
    if (id) this.#selected = new Set([id]);
    this.#panel();
    this.#overlay();
    if (!id) return this.#say('Cropping done');
    this.#stage.focus({ preventScroll: true });
    this.#say('Cropping. Drag the edges or the picture, Escape finishes');
  }
  /** The whole picture, faintly, behind the part that is kept. */
  #showGhost(page: Page, item: ImageItem | undefined): void {
    const url = item && this.#images.get(item.file);
    this.#ghost.hidden = !url;
    if (!item || !url) return;
    if (this.#ghost.getAttribute('src') !== url) this.#ghost.src = url;
    const { source } = imageFrame(item);
    const zoom = this.#zoom;
    const centre = this.#screen(page, item.x + item.width / 2, item.y + item.height / 2);
    const [dx, dy] = [source.x - item.width / 2, source.y - item.height / 2];
    Object.assign(this.#ghost.style, {
      left: `${centre.x + dx * zoom}px`,
      top: `${centre.y + dy * zoom}px`,
      width: `${source.width * zoom}px`,
      height: `${source.height * zoom}px`,
      transformOrigin: `${-dx * zoom}px ${-dy * zoom}px`,
      transform: `rotate(${item.rotation}deg)`,
    });
  }
  /** Fill and fit need to know the shape of the picture. */
  async #fitImage(id: string, fit: string): Promise<void> {
    const item = this.#page.items.find((entry) => entry.id === id);
    if (item?.type !== 'image') return;
    let { ratio } = item;
    if (fit && !ratio) {
      const picture = new Image();
      picture.src = this.#images.get(item.file) ?? '';
      try {
        await picture.decode();
      } catch {
        return this.#say('This picture is not loaded yet.');
      }
      ratio = picture.naturalWidth / picture.naturalHeight;
    }
    const patch = { fit: (fit || undefined) as 'fill', ...(ratio ? { ratio } : {}) };
    this.#commit(changeItems(this.#scene, this.#pageId, new Map([[id, patch]])));
  }

  // Writing in place.
  #write(id: string, made = false): void {
    const item = this.#page.items.find((entry) => entry.id === id);
    if (this.#options.readOnly || item?.type !== 'text') return;
    const range: [number, number] = [0, item.text.length];
    this.#editing = { id, before: item, draft: item, made, range };
    this.#type.hidden = false;
    this.#nodes.get(id)?.setAttribute('visibility', 'hidden');
    this.#selected = new Set([id]);
    this.#panel();
    this.#overlay();
    this.#typed();
  }
  /** Draws the words again, with the selection where it was. */
  #typed(focus = true): void {
    const editing = this.#editing;
    if (!editing) return;
    this.#placeText();
    showText(this.#type, editing.draft, this.#scene.theme, this.#zoom);
    if (!focus) return;
    this.#type.focus();
    selectRange(this.#type, ...editing.range);
  }
  #placeText(): void {
    const editing = this.#editing;
    if (!editing) return;
    const page = this.#page;
    const item = editing.draft;
    const zoom = this.#zoom;
    const lines = wrapText(item, measureText);
    const tall = linesHeight(item, lines);
    const pad = textPadding(item);
    const height = Math.max(item.height, Math.ceil(tall + 2 * pad));
    const centre = this.#screen(page, item.x + item.width / 2, item.y + item.height / 2);
    const spare = Math.max(0, height - 2 * pad - tall);
    const top = pad + (item.valign === 'middle' ? spare / 2 : item.valign === 'bottom' ? spare : 0);
    Object.assign(this.#type.style, {
      left: `${centre.x - (item.width * zoom) / 2}px`,
      top: `${centre.y - (item.height * zoom) / 2}px`,
      width: `${item.width * zoom + 1}px`,
      height: `${height * zoom}px`,
      transform: `rotate(${item.rotation}deg)`,
      transformOrigin: `${(item.width * zoom) / 2}px ${(item.height * zoom) / 2}px`,
      padding: `${top * zoom}px ${pad * zoom}px 0 ${(pad + (item.bullets ? bulletIndent(item.size) : 0)) * zoom}px`,
      fontSize: `${item.size * zoom}px`,
      lineHeight: String(item.lineHeight),
      textAlign: item.align,
      caretColor: resolveColor(item.color, this.#scene.theme),
      background: resolveColor(
        item.fill === 'none' ? page.background : item.fill,
        this.#scene.theme,
      ),
    });
  }
  /** The words changed. The styles move with them. */
  #input(value: string, caret?: number): void {
    const editing = this.#editing;
    if (!editing) return;
    const { draft } = editing;
    const text = value.slice(0, sceneLimits.text);
    const runs = spliceRuns(draft.text, text, draft.runs);
    const next: TextItem = { ...draft, text, runs };
    if (!runs.length) delete next.runs;
    editing.draft = next;
    const range =
      caret === undefined ? readRange(this.#type) : ([caret, caret] as [number, number]);
    if (range) editing.range = range;
    // Styled words are drawn again, so they never differ from what will be kept.
    if (caret !== undefined || draft.runs?.length) this.#typed();
    else this.#placeText();
  }
  /** Gives the selected words a style, or all of them when none are selected. */
  #style(key: keyof RunStyle, value: RunStyle[keyof RunStyle] | 'toggle'): void {
    const editing = this.#editing;
    if (!editing) return;
    const { draft, range } = editing;
    const [from, to] = range[0] === range[1] ? [0, draft.text.length] : range;
    let set = value;
    if (value === 'toggle') set = !allHave(draft, from, to, key as 'bold' | 'italic');
    // A value equal to that of the whole item needs no run.
    if (key !== 'link' && set === draft[key]) set = undefined;
    const runs = styleRuns(draft.runs, from, to, { [key]: set }, draft.text.length);
    const next: TextItem = { ...draft, runs };
    if (!runs.length) delete next.runs;
    editing.draft = next;
    // Selecting inside the words takes the focus, so that happens only when they had it.
    this.#typed(document.activeElement === this.#type);
    this.#pressed();
  }
  #pressed(): void {
    const editing = this.#editing;
    if (!editing) return;
    const [a, b] = editing.range;
    const [from, to] = a === b ? [0, editing.draft.text.length] : [a, b];
    for (const key of ['bold', 'italic'] as const)
      this.#props
        .querySelector(`[data-word="${key}"]`)
        ?.setAttribute('aria-pressed', String(allHave(editing.draft, from, to, key)));
  }
  #finishText(): void {
    const editing = this.#editing;
    if (!editing) return;
    this.#editing = undefined;
    this.#type.hidden = true;
    // A selection left behind would take the copy and paste meant for the items.
    getSelection()?.removeAllRanges();
    this.#type.innerHTML = '';
    this.#nodes.get(editing.id)?.removeAttribute('visibility');
    const page = this.#page;
    const item = page.items.find((entry) => entry.id === editing.id);
    if (item?.type !== 'text') return;
    const { text, runs } = editing.draft;
    if (!text.trim() && item.fill === 'none') {
      this.#selected.delete(item.id);
      this.#commit(removeItems(this.#scene, page.id, new Set([item.id])));
    } else if (
      text !== editing.before.text ||
      JSON.stringify(runs) !== JSON.stringify(editing.before.runs)
    ) {
      const next: TextItem = { ...item, text, runs: runs ?? [] };
      const height = Math.max(item.height, textHeight(next, measureText));
      const patch = { text, runs: next.runs!, height };
      this.#commit(changeItems(this.#scene, page.id, new Map([[item.id, patch]])));
    } else {
      this.#panel();
      this.#overlay();
    }
  }

  #listen(): void {
    const root = this.#root;
    root.addEventListener('click', (event) => this.#click(event));
    root.addEventListener('change', (event) => this.#field(event.target as HTMLInputElement));
    // Pressing a button of the panel must not take the caret out of the words.
    this.#props.addEventListener('mousedown', (event) => {
      if (this.#editing && (event.target as Element).closest('button')) event.preventDefault();
    });
    document.addEventListener('selectionchange', this.#selectionMoved);
    // Looked at a moment later: while focus moves, WebKit does not always say where to.
    const leave = () =>
      setTimeout(() => {
        const at = document.activeElement;
        if (this.#type.contains(at) || this.#props.contains(at)) return;
        this.#finishText();
      });
    this.#type.addEventListener('focusout', leave);
    this.#props.addEventListener('focusout', () => {
      if (this.#editing) leave();
    });
    this.#type.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || command(event) || event.isComposing) return;
      event.preventDefault();
      const range = readRange(this.#type);
      if (!range) return;
      const { text } = this.#editing!.draft;
      this.#input(text.slice(0, range[0]) + '\n' + text.slice(range[1]), range[0] + 1);
    });
    root.addEventListener('input', (event) => {
      const target = event.target;
      if (target === this.#type) {
        if (!(event as InputEvent).isComposing) this.#input(readText(this.#type));
      } else if (target === this.#notes)
        this.#commit(changePage(this.#scene, this.#pageId, { notes: this.#notes!.value }), 'notes');
      else if (target instanceof HTMLInputElement && target.type === 'color') this.#field(target);
    });
    root.addEventListener('keydown', (event) => this.#key(event));
    root.addEventListener('keyup', (event) => {
      if (event.key === ' ') this.#space = false;
    });
    this.#type.addEventListener('compositionend', () => this.#input(readText(this.#type)));

    const stage = this.#stage;
    stage.addEventListener('pointerdown', (event) => this.#down(event));
    stage.addEventListener('pointermove', (event) => {
      if (!this.#drag) return;
      this.#pointer = event;
      this.#frame ||= requestAnimationFrame(() => this.#drive());
    });
    stage.addEventListener('pointerup', (event) => {
      if (!this.#drag) return;
      this.#pointer = event;
      cancelAnimationFrame(this.#frame);
      this.#drive();
      this.#drop();
    });
    stage.addEventListener('pointercancel', () => this.#cancel());
    stage.addEventListener('dblclick', (event) => {
      // The captured pointer makes the stage the target, so the item is looked up by place.
      const under = document.elementFromPoint(event.clientX, event.clientY);
      const id = under?.closest<SVGElement>('[data-item]')?.dataset.item;
      if (!id || this.#enter(id)) return;
      if (this.#page.items.find((item) => item.id === id)?.type === 'image') this.#crop(id);
      else this.#write(id);
    });
    stage.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        if (command(event))
          this.#zoomTo(this.#zoom * Math.exp(-event.deltaY / 200), this.#point(event));
        else {
          this.#pan = { x: this.#pan.x - event.deltaX, y: this.#pan.y - event.deltaY };
          this.#fitted = false;
          this.#view();
        }
      },
      { passive: false },
    );
    // Safari and WebKit tell about a pinch this way.
    let pinched = 1;
    stage.addEventListener('gesturestart', (event) => {
      event.preventDefault();
      pinched = this.#zoom;
    });
    stage.addEventListener('gesturechange', (event) => {
      event.preventDefault();
      this.#zoomTo(pinched * (event as Event & { scale: number }).scale);
    });
    stage.addEventListener('dragover', (event) => event.preventDefault());
    stage.addEventListener('drop', (event) => {
      event.preventDefault();
      const file = event.dataTransfer?.files[0];
      if (file) void this.#addImage(file);
    });

    root.addEventListener('copy', (event) => this.#copy(event, false));
    root.addEventListener('cut', (event) => this.#copy(event, true));
    root.addEventListener('paste', (event) => {
      if (typing(event.target) || this.#options.readOnly) return;
      event.preventDefault();
      this.#pasting = false;
      const data = event.clipboardData;
      const file = [...(data?.files ?? [])].find((entry) => entry.type.startsWith('image/'));
      const text = data?.getData('text/plain') ?? '';
      if (file) void this.#addImage(file);
      else if (text.startsWith(marker)) this.#paste(decodeItems(text.slice(marker.length)));
      else if (text.trim()) this.#addText(text.slice(0, 20_000));
      else this.#paste(this.#clip);
    });

    root.querySelector<HTMLInputElement>('.scn-file')!.addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = '';
      if (file) void this.#addImage(file);
    });
  }
  #pasting = false;
  #copy(event: ClipboardEvent, cut: boolean): void {
    if (typing(event.target) || !this.#items.length) return;
    this.#clip = this.#taken();
    this.#pasted = 0;
    event.clipboardData?.setData('text/plain', marker + JSON.stringify(this.#clip));
    event.preventDefault();
    if (cut) this.#remove();
  }

  #click(event: MouseEvent): void {
    const target = (event.target as Element).closest<HTMLElement>(
      '[data-act],[data-menu],[data-go],[data-layer],[data-value],[data-word]',
    );
    if (!target || !this.#root.contains(target)) return;
    const { act, menu, go, layer, value, field, word } = target.dataset;
    if (word) {
      if (word === 'color') this.#style('color', target.dataset.color);
      else if (word === 'unlink') this.#style('link', undefined);
      else if (word === 'link') this.#linkWords();
      else this.#style(word as 'bold' | 'italic', 'toggle');
    } else if (go) this.#go(go);
    else if (layer) {
      this.#finishText();
      if (event.shiftKey || command(event)) {
        const next = new Set(this.#selected);
        const { ids } = this.#row(layer);
        const all = ids.every((id) => next.has(id));
        for (const id of ids)
          if (all) next.delete(id);
          else next.add(id);
        this.#entered = [];
        this.#pick(this.#whole(next));
      } else this.#pickRows([layer]);
      this.#layers.querySelector<HTMLElement>(`[data-layer="${layer}"]`)?.focus();
    } else if (field && value !== undefined) this.#set(field, value);
    else if (menu) openMenu(target, this.#root, this.#choices(menu));
    else if (act === 'undo') this.#step(this.#past, this.#future, 'Undone');
    else if (act === 'redo') this.#step(this.#future, this.#past, 'Redone');
    else if (act === 'text') this.#addText();
    else if (act === 'image') this.#root.querySelector<HTMLInputElement>('.scn-file')!.click();
    else if (act === 'zoom-in') this.#zoomTo(this.#zoom * 1.2);
    else if (act === 'zoom-out') this.#zoomTo(this.#zoom / 1.2);
    else if (act === 'fit') this.#fit();
    else if (act === 'present') this.#present();
    else if (act === 'delete') this.#remove();
    else if (act === 'group') this.#group();
    else if (act === 'crop') this.#crop(this.#cropping ? undefined : this.#items[0]?.id);
    else if (act === 'ungroup') this.#ungroup();
    else if (act === 'duplicate') this.#duplicate();
    else if (act?.startsWith('page-')) {
      this.#finishText();
      this.#pageAction(act.slice(5) as 'up' | 'down' | 'copy' | 'remove');
    } else if (act) this.#arrange(act);
  }
  #choices(menu: string): Choice[] {
    if (menu === 'shape') {
      const shapes = [
        ['rect', 'Rectangle'],
        ['ellipse', 'Ellipse'],
        ['line', 'Line'],
        ['arrow', 'Arrow'],
      ] as const;
      return [
        ...shapes.map(([shape, label]) => ({ label, pick: () => this.#addShape(shape) })),
        { label: 'Table', pick: () => this.#addData('table') },
        { label: 'Chart', pick: () => this.#addData('chart') },
      ];
    }
    if (menu === 'theme')
      return (Object.keys(themes) as ThemeName[]).map((theme) => ({
        label: themes[theme].label + (theme === this.#scene.theme ? ' (current)' : ''),
        pick: () => this.#commit({ ...this.#scene, theme }),
      }));
    return this.#canvas
      ? framePresets.map((preset) => ({
          label: `${preset.name}, ${preset.width} x ${preset.height}`,
          pick: () => this.#addFrame(preset),
        }))
      : (Object.keys(layouts) as LayoutName[]).map((layout) => ({
          label: layouts[layout],
          pick: () => this.#addPage(layout),
        }));
  }
  #present(): void {
    this.#finishText();
    const at = this.#scene.pages.indexOf(this.#page);
    this.#endShow = present(
      this.#root,
      this.#scene,
      at,
      { ...this.#look, ids: 'show-' },
      (last) => {
        this.#endShow = undefined;
        const page = this.#scene.pages[last];
        if (page && this.#root.isConnected) this.#go(page.id);
      },
    );
  }
  /** A value picked in the side panel. */
  #set(field: string, value: string, tag = ''): void {
    if (field.startsWith('page.')) {
      const key = field.slice(5);
      const preset = framePresets.find(({ name }) => name === value);
      const patch: Partial<Page> =
        key === 'preset'
          ? preset
            ? { width: preset.width, height: preset.height }
            : {}
          : key === 'name'
            ? value.trim()
              ? { name: value.trim() }
              : {}
            : key === 'background'
              ? { background: value }
              : Number(value) >= 16
                ? { [key]: Math.min(20_000, Number(value)) }
                : {};
      if (Object.keys(patch).length)
        this.#commit(changePage(this.#scene, this.#pageId, patch), tag);
      return;
    }
    const [only] = this.#items;
    if (field === 'turn-by') {
      const angle = Number(value);
      if (!value.trim() || !Number.isFinite(angle) || !angle) return;
      const box = around(this.#items.map(bounds));
      const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const patches = turnTogether(this.#items, angle, middle);
      this.#commit(changeItems(this.#scene, this.#pageId, patches), tag);
      return;
    }
    if (field === 'fit' && only) return void this.#fitImage(only.id, value);
    if (field === 'data') {
      const rows = parseRows(value);
      const patch =
        only?.type === 'table' ? (rows.length ? { rows } : undefined) : chartFromRows(rows);
      if (!only || !patch) return this.#say('A chart needs a name and a number in each row.');
      this.#patch(() => patch as ItemPatch, tag);
      return;
    }
    if (field.startsWith('crop.')) {
      if (only?.type !== 'image' || !value.trim() || !Number.isFinite(Number(value))) return;
      const crop: [number, number, number, number] = [...(only.crop ?? uncropped)];
      const side = Number(field.slice(5));
      const share = Math.max(0, Math.min(0.95 - crop[(side + 2) % 4]!, Number(value) / 100));
      // The box follows, so what is kept stays in its place and shape.
      const { visible, source } = imageFrame(only);
      let [left, top] = [visible.x, visible.y];
      let [right, bottom] = [left + visible.width, top + visible.height];
      if (side === 0) left = source.x + share * source.width;
      else if (side === 1) top = source.y + share * source.height;
      else if (side === 2) right = source.x + (1 - share) * source.width;
      else bottom = source.y + (1 - share) * source.height;
      const window = { x: left, y: top, width: right - left, height: bottom - top };
      this.#patch(() => cropTo(only, window), tag);
      return;
    }
    const words = ['font', 'align', 'valign', 'color', 'fill', 'stroke', 'chart'];
    const flags = ['bold', 'italic', 'bullets', 'header'];
    const read = words.includes(field)
      ? value
      : flags.includes(field)
        ? value === 'true'
        : Number(value);
    if (typeof read === 'number' && (!value.trim() || !Number.isFinite(read))) return;
    const patch = (item: Item): ItemPatch => {
      const next = { [field]: field === 'opacity' ? (read as number) / 100 : read } as ItemPatch;
      // A style of the whole text takes over from its parts.
      if (item.type === 'text' && item.runs) next.runs = withoutStyle(item.runs, [field]);
      // Words that no longer fit make their box taller.
      if (
        item.type === 'text' &&
        ['size', 'font', 'bold', 'italic', 'bullets', 'width'].includes(field)
      )
        next.height = Math.max(
          item.height,
          textHeight({ ...item, ...next } as TextItem, measureText),
        );
      return next;
    };
    this.#patch(patch, tag);
  }
  #linkWords(): void {
    const input = this.#props.querySelector<HTMLInputElement>('[data-words="link"]');
    const value = input?.value.trim() ?? '';
    const link = safeLink(/^[a-z]+:/i.test(value) ? value : value && `https://${value}`);
    if (link) this.#style('link', link);
    else this.#say('A link begins with https:// or mailto:');
  }
  #field(input: HTMLInputElement): void {
    const words = input.dataset.words;
    if (words === 'color') return this.#style('color', input.value);
    if (words === 'size') {
      if (Number(input.value) >= 4) this.#style('size', Math.min(800, Number(input.value)));
      return;
    }
    if (words === 'link') return;
    const field = input.dataset.field;
    if (field) this.#set(field, input.value, input.type === 'color' ? field : '');
  }

  #key(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    const stop = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (this.#editing && target.dataset.words === 'link' && event.key === 'Enter') {
      stop();
      this.#linkWords();
      return;
    }
    if (target === this.#type) {
      event.stopPropagation();
      const shortcut = command(event) ? event.key.toLowerCase() : '';
      if (shortcut === 'b' || shortcut === 'i') {
        stop();
        this.#style(shortcut === 'b' ? 'bold' : 'italic', 'toggle');
      } else if (shortcut === 'k') {
        stop();
        this.#props.querySelector<HTMLInputElement>('[data-words="link"]')?.focus();
      } else if (event.key === 'Escape' || (event.key === 'Enter' && command(event))) {
        stop();
        this.#finishText();
        this.#stage.focus();
      }
      return;
    }
    if (typing(target) || target.closest('dialog, .scn-menu')) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const strip = target.closest('.scn-pages');
    const layer = target.dataset.layer;
    if (command(event)) {
      if (key === 'z')
        this.#step(
          event.shiftKey ? this.#future : this.#past,
          event.shiftKey ? this.#past : this.#future,
          event.shiftKey ? 'Redone' : 'Undone',
        );
      else if (key === 'y') this.#step(this.#future, this.#past, 'Redone');
      else if (key === '=' || key === '+') this.#zoomTo(this.#zoom * 1.2);
      else if (key === '-') this.#zoomTo(this.#zoom / 1.2);
      else if (key === '0') this.#fit();
      else if (key === 'd') {
        if (strip) this.#pageAction('copy');
        else this.#duplicate();
      } else if (key === 'a') this.#pick(this.#whole(this.#page.items.map(({ id }) => id)));
      else if (key === 'g') {
        if (event.shiftKey) this.#ungroup();
        else this.#group();
      } else if (key === ']' || key === '}') this.#arrange(event.shiftKey ? 'front' : 'forward');
      else if (key === '[' || key === '{') this.#arrange(event.shiftKey ? 'back' : 'backward');
      else {
        // Copy and paste come as events of the clipboard. These two make sure they happen.
        if ((key === 'c' || key === 'x') && this.#items.length) {
          this.#clip = this.#taken();
          this.#pasted = 0;
        } else if (key === 'v' && this.#clip.length && !this.#options.readOnly) {
          this.#pasting = true;
          setTimeout(() => {
            if (this.#pasting) this.#paste(this.#clip);
            this.#pasting = false;
          }, 60);
        }
        return;
      }
      stop();
      return;
    }
    if (strip) {
      const at = this.#scene.pages.indexOf(this.#page);
      const by = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[key];
      if (by && event.shiftKey && this.#canvas && target.dataset.go) {
        // Frames move over the surface from their list too.
        const page = this.#page;
        const across = key === 'ArrowLeft' || key === 'ArrowRight';
        const patch = across ? { x: (page.x ?? 0) + by * 10 } : { y: (page.y ?? 0) + by * 10 };
        this.#commit(changePage(this.#scene, page.id, patch), `frame ${page.id}`);
      } else if (by && event.altKey) this.#pageAction(by < 0 ? 'up' : 'down');
      else if (by) {
        const page = this.#scene.pages[at + by];
        if (page) {
          this.#go(page.id);
          this.#strip.querySelector<HTMLElement>(`[data-go="${page.id}"]`)?.focus();
        }
      } else if (key === 'Delete' || key === 'Backspace') this.#pageAction('remove');
      else return;
      stop();
      return;
    }
    if (layer) {
      const keys = [...this.#layers.querySelectorAll<HTMLElement>('[data-layer]')].map(
        (node) => node.dataset.layer!,
      );
      const row = this.#row(layer);
      const picked = row.ids.every((id) => this.#selected.has(id));
      const by = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
      const focus = (next: string) => {
        this.#layers
          .querySelectorAll<HTMLElement>('[data-layer]')
          .forEach((node) => (node.tabIndex = node.dataset.layer === next ? 0 : -1));
        this.#layers.querySelector<HTMLElement>(`[data-layer="${next}"]`)?.focus();
      };
      if (by && event.altKey) {
        if (!picked) this.#pickRows([layer]);
        this.#arrange(by < 0 ? 'forward' : 'backward');
      } else if (by) {
        const next = keys[keys.indexOf(layer) + by];
        if (next) {
          if (event.shiftKey) {
            const ids = [...this.#selected, ...row.ids, ...this.#row(next).ids];
            this.#entered = [];
            this.#pick(this.#whole(ids));
          } else this.#pickRows([next]);
          focus(next);
        }
      } else if (key === ' ') {
        const next = new Set(this.#selected);
        for (const id of row.ids)
          if (picked) next.delete(id);
          else next.add(id);
        this.#entered = [];
        this.#pick(this.#whole(next));
      } else if (key === 'Delete' || key === 'Backspace') {
        if (!picked) this.#pickRows([layer]);
        this.#remove();
        this.#layers.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
      } else if (key === 'Enter') {
        this.#pickRows([layer]);
        if (!this.#enter(row.ids[0]!) || row.ids[0] !== layer) {
          if (row.ids[0] === layer) this.#write(layer);
        }
      } else if (key === 'Escape' && this.#entered.length) this.#leave();
      else return;
      stop();
      return;
    }
    if (target !== this.#stage) return;
    const items = this.#items;
    const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
      key
    ];
    if (key === ' ') this.#space = true;
    else if (arrow && items.length) {
      const by = event.shiftKey ? 10 : 1;
      this.#patch(
        (item) => ({ x: item.x + arrow[0]! * by, y: item.y + arrow[1]! * by }),
        `nudge ${[...this.#selected].join()}`,
      );
    } else if (arrow && !this.#canvas) {
      const next = this.#scene.pages[this.#scene.pages.indexOf(this.#page) + arrow[0]! + arrow[1]!];
      if (next) this.#go(next.id);
    } else if (arrow) {
      this.#pan = { x: this.#pan.x - arrow[0]! * 60, y: this.#pan.y - arrow[1]! * 60 };
      this.#fitted = false;
      this.#view();
    } else if (key === 'Delete' || key === 'Backspace') this.#remove();
    else if ((key === 'Enter' || key === 'Escape') && this.#cropping && !this.#drag)
      this.#crop(undefined);
    else if (key === 'Enter' && items.length) {
      if (wholeUnits(this.#page.items, this.#selected, this.#entered).length > 1) return;
      if (this.#enter(items[0]!.id)) return stop();
      if (items[0]!.type === 'image') this.#crop(items[0]!.id);
      else this.#write(items[0]!.id);
    } else if (key === 'Escape' && this.#drag) this.#cancel();
    else if (key === 'Escape' && this.#entered.length) this.#leave();
    else if (key === 'Escape' && items.length) this.#pick([]);
    else if (key === 'Tab') {
      // Past the last thing the focus leaves, so the area is no trap.
      const depth = this.#entered.length;
      const all = units(
        this.#page.items.filter((item) =>
          this.#entered.every((group, i) => item.groups?.[i] === group),
        ),
        depth,
      ).map((unit) => unit.map(({ id }) => id));
      const picked = all.filter((ids) => ids.some((id) => this.#selected.has(id)));
      const at = picked.length === 1 ? all.indexOf(picked[0]!) : event.shiftKey ? all.length : -1;
      const next = all[at + (event.shiftKey ? -1 : 1)];
      if (!next) return this.#pick([]);
      this.#pick(next);
    } else return;
    stop();
  }

  #point(event: { clientX: number; clientY: number }): Point {
    const box = this.#stage.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }
  #local(page: Page, at: Point): Point {
    const origin = this.#origin(page);
    return {
      x: (at.x - this.#pan.x) / this.#zoom - origin.x,
      y: (at.y - this.#pan.y) / this.#zoom - origin.y,
    };
  }
  #lines(page: Page, without: ReadonlySet<string>) {
    return snapLines(page.items.filter(({ id }) => !without.has(id)).map(bounds), {
      x: 0,
      y: 0,
      width: page.width,
      height: page.height,
    });
  }

  #down(event: PointerEvent): void {
    if (this.#type.contains(event.target as Node)) return;
    this.#finishText();
    if (event.button === 2) return;
    const from = this.#point(event);
    const element = event.target as Element;
    this.#stage.focus({ preventScroll: true });
    this.#stage.setPointerCapture(event.pointerId);
    event.preventDefault();
    const readOnly = !!this.#options.readOnly;
    const handle = element.closest<SVGElement>('[data-handle]')?.dataset.handle;
    const frame = element.closest<SVGElement>('[data-frame]')?.dataset.frame;
    const hit = element.closest<SVGElement>('[data-item]')?.dataset.item;
    if (event.button === 1 || this.#space) {
      this.#drag = { kind: 'pan', from, pan: this.#pan };
    } else if (handle && !readOnly) {
      const [kind, a, b] = handle.split(':');
      const items = this.#items;
      const page = this.#page;
      const lines = this.#lines(page, this.#selected);
      if (kind === 'crop') {
        const item = items[0] as ImageItem;
        this.#drag = { kind: 'crop', from, item, hx: Number(a), hy: Number(b) };
      } else if (kind === 'turn' && items.length > 1) {
        const box = around(items.map(bounds));
        const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const at = this.#local(page, from);
        const start = (Math.atan2(at.y - middle.y, at.x - middle.x) * 180) / Math.PI;
        this.#drag = { kind: 'turn-all', items, middle, start };
      } else if (kind === 'turn') {
        const at = this.#local(page, from);
        const item = items[0]!;
        const start = Math.atan2(at.y - item.y - item.height / 2, at.x - item.x - item.width / 2);
        this.#drag = { kind: 'rotate', item, start: (start * 180) / Math.PI - item.rotation };
      } else if (kind === 'end')
        this.#drag = { kind: 'end', item: items[0]!, tip: Number(a) as 0 | 1, lines };
      else {
        const box = items.length === 1 ? items[0]! : around(items.map(bounds));
        this.#drag = { kind: 'resize', from, items, box, hx: Number(a), hy: Number(b), lines };
      }
    } else if (frame) {
      this.#go(frame);
      this.#drag = readOnly
        ? { kind: 'pan', from, pan: this.#pan }
        : { kind: 'frame', from, page: this.#page, moved: false };
    } else if (hit) {
      const owner = this.#scene.pages.find((page) => page.items.some(({ id }) => id === hit))!;
      if (owner.id !== this.#pageId) {
        this.#pageId = owner.id;
        this.#selected.clear();
        this.#entered = [];
        this.#pagesView();
      }
      const unit = this.#unit(hit);
      if (event.shiftKey || command(event)) {
        const next = new Set(this.#selected);
        const off = next.has(hit);
        for (const id of unit)
          if (off) next.delete(id);
          else next.add(id);
        this.#pick(next);
        if (off) return;
      } else if (!this.#selected.has(hit)) this.#pick(unit);
      else this.#overlay();
      if (readOnly) return;
      const items = this.#items;
      if (this.#cropping === hit && items[0]?.type === 'image') {
        this.#drag = { kind: 'crop', from, item: items[0], hx: 0, hy: 0 };
        return;
      }
      this.#drag = {
        kind: 'move',
        from,
        items,
        box: around(items.map(bounds)),
        lines: this.#lines(this.#page, this.#selected),
        moved: false,
      };
    } else {
      if (this.#canvas) {
        const under = this.#frameUnder(from);
        if (under && under.id !== this.#pageId) {
          this.#pageId = under.id;
          this.#selected.clear();
          this.#pagesView();
        }
      }
      const kept = event.shiftKey ? new Set(this.#selected) : new Set<string>();
      if (!event.shiftKey) this.#entered = [];
      this.#cropping = undefined;
      this.#drag = { kind: 'marquee', from, to: from, kept };
      this.#pick(kept);
    }
  }
  #frameUnder(at: Point): Page | undefined {
    return this.#scene.pages.findLast((page) => {
      const { x, y } = this.#local(page, at);
      return x >= 0 && y >= 0 && x <= page.width && y <= page.height;
    });
  }

  #drive(): void {
    this.#frame = 0;
    const drag = this.#drag;
    const event = this.#pointer;
    if (!drag || !event) return;
    const to = this.#point(event);
    const page = this.#page;
    const zoom = this.#zoom;
    // Six pixels of the screen, whatever the zoom. Alt turns it off.
    const within = event.altKey ? -1 : 6 / zoom;
    this.#guides = {};
    if (drag.kind === 'pan') {
      this.#pan = { x: drag.pan.x + to.x - drag.from.x, y: drag.pan.y + to.y - drag.from.y };
      this.#fitted = false;
      this.#view();
      return;
    }
    if (drag.kind === 'marquee') {
      drag.to = to;
      const a = this.#local(page, drag.from);
      const b = this.#local(page, to);
      const inside = page.items.filter((item) => {
        const box = bounds(item);
        return (
          box.x < Math.max(a.x, b.x) &&
          box.x + box.width > Math.min(a.x, b.x) &&
          box.y < Math.max(a.y, b.y) &&
          box.y + box.height > Math.min(a.y, b.y)
        );
      });
      const within = inside.filter((item) =>
        this.#entered.every((group, i) => item.groups?.[i] === group),
      );
      const next = new Set([...drag.kept, ...this.#whole(within.map(({ id }) => id))]);
      if (next.size !== this.#selected.size || [...next].some((id) => !this.#selected.has(id)))
        this.#pick(next);
      else this.#overlay();
      return;
    }
    if (drag.kind === 'crop') {
      const { item, hx, hy } = drag;
      const pull = turn((to.x - drag.from.x) / zoom, (to.y - drag.from.y) / zoom, -item.rotation);
      const { visible, source } = imageFrame(item);
      let [left, top] = [visible.x, visible.y];
      let [right, bottom] = [left + visible.width, top + visible.height];
      const within = (value: number, low: number, high: number) =>
        Math.max(low, Math.min(high, value));
      if (hx < 0) left = within(left + pull.x, source.x, right - 8);
      if (hx > 0) right = within(right + pull.x, left + 8, source.x + source.width);
      if (hy < 0) top = within(top + pull.y, source.y, bottom - 8);
      if (hy > 0) bottom = within(bottom + pull.y, top + 8, source.y + source.height);
      const window = { x: left, y: top, width: right - left, height: bottom - top };
      let patch = cropTo(item, window);
      if (!hx && !hy) {
        // The picture moves under its box, which stays.
        const stay = cropTo(item, window);
        patch = cropTo(item, { ...window, x: left - pull.x, y: top - pull.y });
        patch = { ...patch, x: stay.x!, y: stay.y! };
      }
      this.#show({ ...item, ...patch } as Item, item);
    } else if (drag.kind === 'turn-all') {
      const at = this.#local(page, to);
      const { middle, start, items } = drag;
      let angle = (Math.atan2(at.y - middle.y, at.x - middle.x) * 180) / Math.PI - start;
      angle = event.shiftKey ? Math.round(angle / 15) * 15 : Math.round(angle);
      const patches = turnTogether(items, angle, middle);
      for (const item of items) this.#show({ ...item, ...patches.get(item.id) } as Item, item);
    } else if (drag.kind === 'rotate') {
      const { item } = drag;
      const at = this.#local(page, to);
      let angle =
        (Math.atan2(at.y - item.y - item.height / 2, at.x - item.x - item.width / 2) * 180) /
          Math.PI -
        drag.start;
      angle = event.shiftKey
        ? Math.round(angle / 15) * 15
        : Math.abs(angle - Math.round(angle / 90) * 90) < 3
          ? Math.round(angle / 90) * 90
          : Math.round(angle);
      this.#show({ ...item, rotation: ((angle % 360) + 360) % 360 }, item);
    } else if (drag.kind === 'end') {
      const fixed = tips(drag.item)[drag.tip ? 0 : 1]!;
      let at = this.#local(page, to);
      const stuck = snap({ x: at.x, y: at.y, width: 0, height: 0 }, drag.lines, within);
      at = { x: at.x + stuck.dx, y: at.y + stuck.dy };
      this.#guides = stuck;
      const [a, b] = drag.tip ? [fixed, at] : [at, fixed];
      let angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      const length = Math.max(8, Math.hypot(b.x - a.x, b.y - a.y));
      if (event.shiftKey) angle = Math.round(angle / 15) * 15;
      const half = turn(length / 2, 0, angle);
      const centre = drag.tip
        ? { x: a.x + half.x, y: a.y + half.y }
        : { x: b.x - half.x, y: b.y - half.y };
      this.#show(
        {
          ...drag.item,
          width: length,
          x: centre.x - length / 2,
          y: centre.y - drag.item.height / 2,
          rotation: (angle + 360) % 360,
        },
        drag.item,
      );
    } else {
      let dx = (to.x - drag.from.x) / zoom;
      let dy = (to.y - drag.from.y) / zoom;
      if (
        drag.kind !== 'resize' &&
        !drag.moved &&
        Math.hypot(to.x - drag.from.x, to.y - drag.from.y) < 3
      )
        return;
      if (drag.kind === 'frame') {
        drag.moved = true;
        this.#frameAt = {
          x: Math.round((drag.page.x ?? 0) + dx),
          y: Math.round((drag.page.y ?? 0) + dy),
        };
        this.#world
          .querySelector(`[data-page="${drag.page.id}"]`)
          ?.setAttribute('transform', `translate(${this.#frameAt.x} ${this.#frameAt.y})`);
      } else if (drag.kind === 'move') {
        drag.moved = true;
        if (event.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const stuck = snap(
          { ...drag.box, x: drag.box.x + dx, y: drag.box.y + dy },
          drag.lines,
          within,
        );
        this.#guides = stuck;
        dx += stuck.dx;
        dy += stuck.dy;
        for (const item of drag.items)
          this.#show({ ...item, x: Math.round(item.x + dx), y: Math.round(item.y + dy) }, item);
      } else this.#resize(drag, dx, dy, event, within);
    }
    this.#overlay();
  }
  #resize(
    drag: Extract<Drag, { kind: 'resize' }>,
    dx: number,
    dy: number,
    event: PointerEvent,
    within: number,
  ): void {
    const { items, box, hx, hy } = drag;
    const rotation = items.length === 1 ? items[0]!.rotation : 0;
    if (!rotation) {
      // The edge being pulled sticks to the lines around it.
      const stuck = snap(
        {
          x: hx ? box.x + (hx > 0 ? box.width : 0) + dx : NaN,
          y: hy ? box.y + (hy > 0 ? box.height : 0) + dy : NaN,
          width: 0,
          height: 0,
        },
        drag.lines,
        within,
      );
      dx += stuck.dx;
      dy += stuck.dy;
      this.#guides = stuck;
    }
    const pull = turn(dx, dy, -rotation);
    let width = Math.max(8, box.width + pull.x * hx);
    let height = Math.max(8, box.height + pull.y * hy);
    // Pictures and groups keep their shape unless Shift asks otherwise, the rest only with it.
    const keeps = items.length > 1 || items[0]!.type === 'image';
    if (hx && hy && keeps !== event.shiftKey) {
      const scale = Math.max(width / box.width, height / box.height);
      width = box.width * scale;
      height = box.height * scale;
    }
    const grown = turn((hx * (width - box.width)) / 2, (hy * (height - box.height)) / 2, rotation);
    const next = {
      x: box.x + box.width / 2 + grown.x - width / 2,
      y: box.y + box.height / 2 + grown.y - height / 2,
      width,
      height,
    };
    const [sx, sy] = [next.width / box.width, next.height / box.height];
    if (items.length === 1) {
      const [item] = items as [Item];
      const [x, y] = [Math.round(next.x), Math.round(next.y)];
      const size = { width: Math.round(width), height: Math.round(height) };
      this.#show({ ...item, x, y, ...size }, item);
      return;
    }
    for (const item of items) {
      // One lying on its side grows along the other edge.
      const sideways = Math.abs((item.rotation % 180) - 90) < 45;
      const wide = Math.max(1, item.width * (sideways ? sy : sx));
      const tall = Math.max(1, item.height * (sideways ? sx : sy));
      this.#show(
        {
          ...item,
          x: Math.round(next.x + (item.x + item.width / 2 - box.x) * sx - wide / 2),
          y: Math.round(next.y + (item.y + item.height / 2 - box.y) * sy - tall / 2),
          width: Math.round(wide),
          height: Math.round(tall),
        },
        item,
      );
    }
  }

  #cancel(): void {
    if (!this.#drag) return;
    this.#drag = undefined;
    this.#preview.clear();
    this.#frameAt = undefined;
    this.#guides = {};
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#drawn.shape = '';
    this.#draw();
    this.#overlay();
  }
  #drop(): void {
    const drag = this.#drag;
    this.#drag = undefined;
    this.#guides = {};
    const changed = [...this.#preview.values()];
    for (const item of changed) this.#drawn.items.delete(item.id);
    const frameAt = this.#frameAt;
    this.#preview.clear();
    this.#frameAt = undefined;
    if (drag?.kind === 'frame') this.#drawn.shape = '';
    if (drag?.kind === 'frame' && frameAt)
      this.#commit(changePage(this.#scene, drag.page.id, frameAt));
    else if (changed.length) {
      const page = this.#page;
      let next = changeItems(this.#scene, page.id, new Map(changed.map((item) => [item.id, item])));
      // An item dropped on another frame belongs to that frame from now on.
      if (this.#canvas && drag?.kind === 'move') {
        // What is held together goes to one frame together.
        const moved = new Map<string, Item[]>();
        for (const unit of units(changed, this.#entered.length)) {
          const box = around(unit.map(bounds));
          const centre = {
            x: box.x + box.width / 2 + (page.x ?? 0),
            y: box.y + box.height / 2 + (page.y ?? 0),
          };
          const inside = (frame: Page) =>
            centre.x >= (frame.x ?? 0) &&
            centre.y >= (frame.y ?? 0) &&
            centre.x <= (frame.x ?? 0) + frame.width &&
            centre.y <= (frame.y ?? 0) + frame.height;
          const target = inside(page) ? undefined : this.#scene.pages.findLast(inside);
          if (!target) continue;
          const list = moved.get(target.id) ?? [];
          moved.set(target.id, list);
          for (const item of unit) {
            const groups = item.groups?.slice(this.#entered.length) ?? [];
            const next: Item = {
              ...item,
              groups,
              x: item.x + (page.x ?? 0) - (target.x ?? 0),
              y: item.y + (page.y ?? 0) - (target.y ?? 0),
            };
            if (!groups.length) delete next.groups;
            list.push(next);
          }
        }
        const gone = new Set([...moved.values()].flat().map(({ id }) => id));
        if (gone.size) {
          next = removeItems(next, page.id, gone);
          for (const [target, list] of moved) next = addItems(next, target, list);
          this.#entered = [];
        }
        const owner = next.pages.find((entry) =>
          entry.items.some(({ id }) => id === changed[0]!.id),
        );
        if (owner) this.#pageId = owner.id;
      }
      this.#commit(next);
    } else this.#overlay();
  }
}

/** The two ends of a line, which lies across the middle of its box. */
function tips(item: Item): [Point, Point] {
  const centre = { x: item.x + item.width / 2, y: item.y + item.height / 2 };
  const half = turn(item.width / 2, 0, item.rotation);
  return [
    { x: centre.x - half.x, y: centre.y - half.y },
    { x: centre.x + half.x, y: centre.y + half.y },
  ];
}
const typing = (target: EventTarget | null): boolean =>
  (target instanceof HTMLElement && !!target.closest('[contenteditable]')) ||
  target instanceof HTMLInputElement ||
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLSelectElement;
const selectorOf = (node: HTMLElement): string => {
  const { field, value, act } = node.dataset;
  if (act) return `[data-act="${act}"]`;
  if (!field) return '';
  if (node instanceof HTMLButtonElement && value !== 'true' && value !== 'false')
    return `[data-field="${field}"][data-value="${value}"]`;
  return node instanceof HTMLInputElement && node.type === 'color'
    ? `input[type="color"][data-field="${field}"]`
    : `[data-field="${field}"]`;
};
function decodeItems(source: string): Item[] {
  try {
    const value: unknown = JSON.parse(source);
    return Array.isArray(value)
      ? value.slice(0, 200).flatMap((entry) => decodeItem(entry) ?? [])
      : [];
  } catch {
    return [];
  }
}
