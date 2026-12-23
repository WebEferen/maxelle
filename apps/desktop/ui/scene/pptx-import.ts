// Reads the text, pictures and shapes of a PowerPoint file, and says what it left out.
import { strFromU8, unzipSync } from 'fflate';
import {
  decodeScene,
  sceneLimits,
  turn,
  type FontName,
  type Item,
  type Page,
  type Run,
  type Scene,
} from '@maxelle/core';

export interface Element {
  name: string;
  attrs: Record<string, string>;
  children: Element[];
  text: string;
}

const entities: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};
const decode = (value: string) =>
  value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) =>
    name
      ? (entities[name] ?? all)
      : String.fromCodePoint(Math.min(0x10ffff, dec ? Number(dec) : parseInt(hex, 16))),
  );

/** Enough XML for Office files. Names lose their prefix, attributes keep theirs. */
export function parseXml(source: string): Element {
  const root: Element = { name: '', attrs: {}, children: [], text: '' };
  const open = [root];
  let budget = 400_000;
  for (const [token, close, name, about = '', alone, text] of source.matchAll(
    /<(\/?)([A-Za-z_][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|<[!?][^>]*>|([^<]+)/g,
  )) {
    const at = open.at(-1)!;
    if (text !== undefined) at.text += decode(text);
    else if (name === undefined) continue;
    else if (close) {
      if (open.length > 1) open.pop();
    } else {
      if (--budget < 0 || open.length > 100)
        throw new Error('This presentation is too large to read.');
      const element: Element = {
        name: name.slice(name.indexOf(':') + 1),
        attrs: {},
        children: [],
        text: '',
      };
      for (const [, key, double, single] of about.matchAll(
        /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
      ))
        element.attrs[key!] = decode(double ?? single ?? '');
      at.children.push(element);
      if (!alone && !token.endsWith('/>')) open.push(element);
    }
  }
  return root;
}
const all = (from: Element | undefined, name: string): Element[] =>
  from?.children.filter((child) => child.name === name) ?? [];
const one = (from: Element | undefined, ...path: string[]): Element | undefined =>
  path.reduce<Element | undefined>((at, name) => at?.children.find((c) => c.name === name), from);
function every(from: Element, name: string, found: Element[] = []): Element[] {
  for (const child of from.children) {
    if (child.name === name) found.push(child);
    every(child, name, found);
  }
  return found;
}

const mostBytes = 200_000_000;
const mostPicture = 20 * 1024 * 1024;
const pictureTypes: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

export interface Imported {
  scene: Scene;
  /** What the file holds that the presentation does not. Each line is one kind of thing. */
  leftOut: string[];
}

export async function importPptx(
  data: Uint8Array,
  addImage: (file: File) => Promise<string>,
): Promise<Imported> {
  let budget = mostBytes;
  let count = 0;
  const parts = unzipSync(data, {
    // The sizes are checked before unpacking, so a small file cannot fill the memory.
    filter: ({ originalSize }) => {
      if ((budget -= originalSize) < 0 || ++count > 5000)
        throw new Error('This presentation is too large to read.');
      return true;
    },
  });
  const cache = new Map<string, Element>();
  const read = (part: string): Element | undefined => {
    if (!parts[part]) return undefined;
    let found = cache.get(part);
    if (!found) cache.set(part, (found = parseXml(strFromU8(parts[part]))));
    return found;
  };
  const relationsOf = (part: string) => {
    const folder = part.slice(0, part.lastIndexOf('/') + 1);
    const list = read(`${folder}_rels/${part.slice(folder.length)}.rels`);
    return new Map(
      all(one(list, 'Relationships'), 'Relationship').map(({ attrs }) => {
        const path = attrs.Target?.startsWith('/') ? [] : folder.split('/').filter(Boolean);
        for (const step of (attrs.Target ?? '').split('/'))
          if (step === '..') path.pop();
          else if (step && step !== '.') path.push(step);
        return [
          attrs.Id!,
          {
            type: attrs.Type?.slice(attrs.Type.lastIndexOf('/') + 1) ?? '',
            part: attrs.TargetMode === 'External' ? '' : path.join('/'),
            address: attrs.TargetMode === 'External' ? (attrs.Target ?? '') : '',
          },
        ];
      }),
    );
  };
  const related = (part: string, type: string) =>
    [...relationsOf(part).values()].find((entry) => entry.type === type)?.part ?? '';

  const root = one(read('ppt/presentation.xml'), 'presentation');
  if (!root) throw new Error('This file is not a PowerPoint presentation.');
  const size = one(root, 'sldSz')?.attrs;
  const cx = Number(size?.cx) || 12_192_000;
  const cy = Number(size?.cy) || 6_858_000;
  // Every deck becomes 1280 wide, like the ones made here.
  const scale = 1280 / cx;
  const height = Math.round(cy * scale);
  const points = 12_700 * scale;

  const lost = new Map<string, number>();
  const lose = (what: string): void => void lost.set(what, (lost.get(what) ?? 0) + 1);
  const files = new Map<string, string>();
  const items: { count: number } = { count: 0 };

  const links = relationsOf('ppt/presentation.xml');
  const slides = all(one(root, 'sldIdLst'), 'sldId')
    .map(({ attrs }) => links.get(attrs['r:id'] ?? '')?.part ?? '')
    .filter((part) => parts[part]);
  if (slides.length > sceneLimits.pages) lose('slides past the first 200');

  const pages: Page[] = [];
  for (const [index, part] of slides.slice(0, sceneLimits.pages).entries()) {
    const slide = one(read(part), 'sld');
    const layoutPart = related(part, 'slideLayout');
    const masterPart = related(layoutPart, 'slideMaster');
    const layout = one(read(layoutPart), 'sldLayout');
    const master = one(read(masterPart), 'sldMaster');
    const theme = read(related(masterPart, 'theme'));
    const scheme = theme ? every(theme, 'clrScheme')[0] : undefined;
    const fontScheme = theme ? every(theme, 'fontScheme')[0] : undefined;
    const map = one(master, 'clrMap')?.attrs ?? {};

    const color = (from: Element | undefined): string | undefined => {
      const choice = from?.children.find((c) => c.name.endsWith('Clr'));
      if (!choice) return undefined;
      let hex: string | undefined =
        choice.name === 'srgbClr' ? choice.attrs.val : choice.attrs.lastClr;
      if (choice.name === 'prstClr') hex = choice.attrs.val === 'white' ? 'FFFFFF' : '000000';
      if (choice.name === 'schemeClr') {
        const name = choice.attrs.val ?? '';
        const mapped =
          map[name] ?? { tx1: 'dk1', bg1: 'lt1', tx2: 'dk2', bg2: 'lt2' }[name] ?? name;
        const entry = one(scheme, mapped)?.children[0];
        hex = entry?.attrs.val && entry.name === 'srgbClr' ? entry.attrs.val : entry?.attrs.lastClr;
      }
      if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return undefined;
      const times = Number(one(choice, 'lumMod')?.attrs.val ?? 100_000) / 100_000;
      const plus = Number(one(choice, 'lumOff')?.attrs.val ?? 0) / 100_000;
      return (
        '#' +
        [0, 2, 4]
          .map((at) =>
            Math.round(
              Math.min(255, Math.max(0, parseInt(hex.slice(at, at + 2), 16) * times + 255 * plus)),
            )
              .toString(16)
              .padStart(2, '0'),
          )
          .join('')
      );
    };
    const fill = (from: Element | undefined): string | undefined => {
      if (!from) return undefined;
      if (one(from, 'noFill')) return 'none';
      const gradient = one(from, 'gradFill');
      if (gradient) {
        lose('gradient fills (the first colour is used)');
        return color(one(gradient, 'gsLst', 'gs'));
      }
      if (one(from, 'pattFill')) lose('pattern fills');
      return color(one(from, 'solidFill'));
    };
    const background = (from: Element | undefined): string | undefined => {
      const bg = one(from, 'cSld', 'bg');
      if (one(bg, 'bgPr', 'blipFill')) lose('background pictures');
      return fill(one(bg, 'bgPr')) ?? color(one(bg, 'bgRef'));
    };
    const ink = color(parseXml('<a:schemeClr val="tx1"/>')) ?? '#000000';
    const family = (value: string | undefined, heading: boolean): FontName => {
      const face =
        value?.startsWith('+') || !value
          ? (one(
              fontScheme,
              value?.startsWith('+mj') || (!value && heading) ? 'majorFont' : 'minorFont',
              'latin',
            )?.attrs.typeface ?? 'Calibri')
          : value;
      if (/century gothic|avant/i.test(face)) return 'display';
      if (/cambria|times|georgia|garamond|serif$/i.test(face) && !/sans/i.test(face))
        return 'serif';
      if (/courier|consolas|mono|menlo/i.test(face)) return 'mono';
      if (!/calibri|carlito|aptos/i.test(face)) lose('fonts replaced by the closest one here');
      return 'sans';
    };

    const opacity = (from: Element | undefined): number | undefined => {
      const alpha = one(from, 'solidFill')?.children[0];
      const value = one(alpha, 'alpha')?.attrs.val;
      return value === undefined ? undefined : Number(value) / 100_000;
    };

    /** The same placeholder on the layout and on the master, which fill in what a slide leaves open. */
    const inherited = (placeholder: Element | undefined): Element[] => {
      if (!placeholder) return [];
      const { type, idx } = placeholder.attrs;
      const same = (kind = 'body') =>
        kind === 'ctrTitle' ? 'title' : kind === 'subTitle' ? 'body' : kind;
      return [layout, master].flatMap((from) => {
        const shapes = all(one(from, 'cSld', 'spTree'), 'sp');
        const holder = (shape: Element) => one(shape, 'nvSpPr', 'nvPr', 'ph')?.attrs;
        const found =
          shapes.find(
            (shape) => idx !== undefined && from === layout && holder(shape)?.idx === idx,
          ) ?? shapes.find((shape) => holder(shape) && same(holder(shape)!.type) === same(type));
        return found ? [found] : [];
      });
    };

    const found: Partial<Item>[] = [];
    type Space = (box: { x: number; y: number; width: number; height: number }) => typeof box;
    const boxOf = (xfrm: Element | undefined, space: Space) => {
      const off = one(xfrm, 'off')?.attrs;
      const ext = one(xfrm, 'ext')?.attrs;
      if (!off || !ext) return undefined;
      return space({
        x: Number(off.x),
        y: Number(off.y),
        width: Number(ext.cx),
        height: Number(ext.cy),
      });
    };
    const px = (box: { x: number; y: number; width: number; height: number }) => ({
      x: box.x * scale,
      y: box.y * scale,
      width: Math.max(1, box.width * scale),
      height: Math.max(1, box.height * scale),
    });
    const turned = (xfrm: Element | undefined) => Number(xfrm?.attrs.rot ?? 0) / 60_000;

    const text = (
      body: Element,
      box: ReturnType<typeof px>,
      extra: {
        rotation: number;
        fill: string;
        holder: Element | undefined;
        from: Element[];
        opacity: number | undefined;
        links: ReturnType<typeof relationsOf>;
      },
    ): void => {
      const { holder } = extra;
      const kind = holder ? (holder.attrs.type ?? 'body') : '';
      const title = kind === 'title' || kind === 'ctrTitle';
      const styles = one(
        master,
        'txStyles',
        title ? 'titleStyle' : holder ? 'bodyStyle' : 'otherStyle',
        'lvl1pPr',
      );
      const levels = [
        ...extra.from.map((shape) => one(shape, 'txBody', 'lstStyle', 'lvl1pPr')),
        styles,
      ];
      const paragraphs = all(body, 'p');
      const pieces = paragraphs.flatMap((paragraph, index) => [
        ...(index ? [{ words: '\n', about: undefined }] : []),
        ...paragraph.children.flatMap((child) =>
          child.name === 'br'
            ? [{ words: '\n', about: undefined }]
            : child.name === 'r' || child.name === 'fld'
              ? [{ words: one(child, 't')?.text ?? '', about: one(child, 'rPr') }]
              : [],
        ),
      ]);
      const whole = pieces.map(({ words }) => words).join('');
      if (!whole.trim()) return;
      const runs = paragraphs.flatMap((p) => all(p, 'r'));
      if (new Set(runs.map((r) => one(r, 'rPr', 'latin')?.attrs.typeface)).size > 1)
        lose('mixed fonts inside one text box (the first one is used)');
      const run = one(runs[0], 'rPr');
      const paragraph = one(
        paragraphs.find((p) => one(p, 'r')),
        'pPr',
      );
      const attr = (name: string) =>
        run?.attrs[name] ??
        levels
          .map((level) => one(level, 'defRPr')?.attrs[name])
          .find((value) => value !== undefined);
      const align =
        paragraph?.attrs.algn ??
        levels.map((level) => level?.attrs.algn).find((value) => value !== undefined);
      const properties = [body, ...extra.from.map((shape) => one(shape, 'txBody'))].map((from) =>
        one(from, 'bodyPr'),
      );
      const anchor = properties
        .map((from) => from?.attrs.anchor)
        .find((value) => value !== undefined);
      const shrink =
        Number(one(one(body, 'bodyPr'), 'normAutofit')?.attrs.fontScale ?? 100_000) / 100_000;
      const sz = Number(attr('sz') ?? (title ? 4400 : holder ? 2800 : 1800)) / 100;
      const bulleted =
        !one(paragraph, 'buNone') &&
        (!!one(paragraph, 'buChar') ||
          !!one(paragraph, 'buAutoNum') ||
          (!title &&
            kind !== 'subTitle' &&
            !!holder &&
            levels.some((level) => one(level, 'buChar'))));
      if (one(paragraph, 'buAutoNum')) lose('numbered lists (shown with bullets)');
      const spacing = Number(one(paragraph, 'lnSpc', 'spcPts')?.attrs.val ?? 0) / 100;
      const runColor =
        color(one(run, 'solidFill')) ??
        levels.map((level) => color(one(level, 'defRPr', 'solidFill'))).find(Boolean);
      // Without a fill the margins inside a box only move the words, so the box takes them.
      const inset = (name: string, usual: number) =>
        Number(
          properties.map((from) => from?.attrs[name]).find((value) => value !== undefined) ?? usual,
        ) * scale;
      const [left, top, right, bottom] =
        extra.fill === 'none'
          ? [
              inset('lIns', 91_440),
              inset('tIns', 45_720),
              inset('rIns', 91_440),
              inset('bIns', 45_720),
            ]
          : [0, 0, 0, 0];
      const level = (name: string) =>
        levels.map((each) => one(each, 'defRPr')?.attrs[name]).find((value) => value !== undefined);
      const usual = {
        bold: attr('b') === '1',
        italic: attr('i') === '1',
        color: runColor ?? ink,
        size: sz * shrink * points,
      };
      let offset = 0;
      const spansOf: Run[] = pieces.map(({ words, about }) => {
        const piece: Run = { start: offset, end: (offset += words.length) };
        if (!about && words === '\n') return piece;
        const bold = (about?.attrs.b ?? level('b')) === '1';
        const italic = (about?.attrs.i ?? level('i')) === '1';
        const size = (Number(about?.attrs.sz ?? level('sz') ?? sz * 100) / 100) * shrink * points;
        const painted = color(one(about, 'solidFill')) ?? usual.color;
        const id = one(about, 'hlinkClick')?.attrs['r:id'];
        const link = id ? extra.links.get(id)?.address : undefined;
        if (bold !== usual.bold) piece.bold = bold;
        if (italic !== usual.italic) piece.italic = italic;
        if (Math.abs(size - usual.size) > 0.1) piece.size = size;
        if (painted !== usual.color) piece.color = painted;
        if (link) piece.link = link;
        return piece;
      });
      found.push({
        type: 'text',
        x: box.x + left,
        y: box.y + top,
        width: Math.max(1, box.width - left - right),
        height: Math.max(1, box.height - top - bottom),
        ...(extra.opacity === undefined ? {} : { opacity: extra.opacity }),
        rotation: extra.rotation,
        text: whole,
        runs: spansOf,
        ...usual,
        font: family(
          one(run, 'latin')?.attrs.typeface ??
            levels.map((level) => one(level, 'defRPr', 'latin')?.attrs.typeface).find(Boolean),
          title,
        ),
        fill: extra.fill,
        align: align === 'ctr' ? 'center' : align === 'r' ? 'right' : 'left',
        valign: anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : 'top',
        lineHeight: spacing ? spacing / sz : 1.2,
        bullets: bulleted,
      });
    };

    let grouped = 0;
    const walk = async (
      tree: Element,
      space: Space,
      links: ReturnType<typeof relationsOf>,
      depth: number,
    ): Promise<void> => {
      for (const node of tree.children) {
        if (items.count + found.length >= sceneLimits.allItems) return lose('items past the limit');
        const properties = one(node, 'spPr') ?? one(node, 'grpSpPr');
        const connector =
          node.name === 'cxnSp' ||
          (node.name === 'sp' &&
            /^(?:line|straightConnector1)$/.test(one(properties, 'prstGeom')?.attrs.prst ?? ''));
        if (node.name === 'sp' && !connector) {
          const holder = one(node, 'nvSpPr', 'nvPr', 'ph');
          const from = inherited(holder);
          const xfrm =
            one(properties, 'xfrm') ??
            from.map((shape) => one(shape, 'spPr', 'xfrm')).find(Boolean);
          const raw = boxOf(xfrm, space);
          const body = one(node, 'txBody');
          const words = body && every(body, 't').some((t) => t.text.trim());
          if (/^(?:dt|ftr|sldNum)$/.test(holder?.attrs.type ?? '')) continue;
          if (!raw) {
            if (words) lose('text boxes without a place');
            continue;
          }
          const box = px(raw);
          const preset = one(properties, 'prstGeom')?.attrs.prst;
          const style = one(node, 'style');
          const background = fill(properties) ?? color(one(style, 'fillRef')) ?? 'none';
          const line = one(properties, 'ln');
          const stroke = line
            ? (fill(line) ?? color(one(style, 'lnRef')) ?? 'none')
            : (color(one(style, 'lnRef')) ?? 'none');
          const plain = !holder && (background !== 'none' || stroke !== 'none');
          if (one(properties, 'custGeom') && plain) lose('custom shapes (drawn as rectangles)');
          else if (preset && !/^(?:rect|roundRect|ellipse)$/.test(preset) && plain)
            lose('special shapes (drawn as rectangles)');
          const textBox = one(node, 'nvSpPr', 'cNvSpPr')?.attrs.txBox === '1';
          const wordsFill =
            words &&
            stroke === 'none' &&
            (preset === undefined || preset === 'rect' || (textBox && preset === 'roundRect'));
          const solid = opacity(properties) ?? opacity(line);
          if (plain && !wordsFill)
            found.push({
              type: 'shape',
              shape: preset === 'ellipse' ? 'ellipse' : 'rect',
              ...(solid === undefined ? {} : { opacity: solid }),
              ...box,
              rotation: turned(xfrm),
              fill: background,
              stroke,
              strokeWidth: Number(line?.attrs.w ?? 9525) * scale,
              radius: preset === 'roundRect' ? Math.min(box.width, box.height) * 0.16 : 0,
            });
          const before = found.length;
          if (words)
            text(body!, box, {
              opacity: wordsFill ? solid : opacity(every(body!, 'rPr')[0]),
              rotation: turned(xfrm),
              fill: wordsFill ? background : 'none',
              holder,
              from,
              links,
            });
          // A shape and its words stay together.
          if (plain && !wordsFill && found.length > before) {
            const group = `g${index + 1}-${++grouped}`;
            for (const item of found.slice(before - 1)) item.groups = [group];
          }
        } else if (connector) {
          const xfrm = one(properties, 'xfrm');
          const raw = boxOf(xfrm, space);
          if (!raw) continue;
          const box = px(raw);
          const line = one(properties, 'ln');
          const flipped = (name: string) => xfrm?.attrs[name] === '1';
          let [ax, ay, bx, by] = [
            box.x,
            box.y,
            box.x + raw.width * scale,
            box.y + raw.height * scale,
          ];
          if (flipped('flipH')) [ax, bx] = [bx, ax];
          if (flipped('flipV')) [ay, by] = [by, ay];
          const head = one(line, 'headEnd')?.attrs.type;
          const tail = one(line, 'tailEnd')?.attrs.type;
          const arrow = (tail && tail !== 'none') || (head && head !== 'none');
          if (head && head !== 'none' && (!tail || tail === 'none'))
            [ax, ay, bx, by] = [bx, by, ax, ay];
          const length = Math.max(1, Math.hypot(bx - ax, by - ay));
          found.push({
            type: 'shape',
            shape: arrow ? 'arrow' : 'line',
            x: (ax + bx - length) / 2,
            y: (ay + by) / 2 - 10,
            width: length,
            height: 20,
            rotation: turned(xfrm) + (Math.atan2(by - ay, bx - ax) * 180) / Math.PI,
            stroke: fill(line) ?? color(one(node, 'style', 'lnRef')) ?? ink,
            strokeWidth: Math.max(1, Number(line?.attrs.w ?? 9525) * scale),
          });
        } else if (node.name === 'pic') {
          if (every(node, 'videoFile').length || every(node, 'audioFile').length)
            lose('video and sound');
          const holder = one(node, 'nvPicPr', 'nvPr', 'ph');
          const xfrm =
            one(properties, 'xfrm') ??
            inherited(holder)
              .map((shape) => one(shape, 'spPr', 'xfrm'))
              .find(Boolean);
          const raw = boxOf(xfrm, space);
          const target =
            links.get(one(node, 'blipFill', 'blip')?.attrs['r:embed'] ?? '')?.part ?? '';
          const bytes = parts[target];
          const kind = target.slice(target.lastIndexOf('.') + 1).toLowerCase();
          const mime = pictureTypes[kind];
          if (!raw || !bytes || !mime || bytes.length > mostPicture) {
            lose('pictures that cannot be shown here (such as EMF, SVG only or linked ones)');
            continue;
          }
          const cut = one(node, 'blipFill', 'srcRect')?.attrs ?? {};
          const crop = ['l', 't', 'r', 'b'].map((side) => Number(cut[side] ?? 0) / 100_000) as [
            number,
            number,
            number,
            number,
          ];
          if (crop.some((side) => side < 0)) lose('the empty margins around pictures');
          const geometry = one(properties, 'prstGeom');
          const preset = geometry?.attrs.prst;
          if (preset && preset !== 'rect' && preset !== 'roundRect')
            lose('the shapes pictures are cut to');
          const rounding =
            preset === 'roundRect'
              ? Number(one(geometry, 'avLst', 'gd')?.attrs.fmla?.split(' ')[1] ?? 16_667) / 100_000
              : 0;
          let file = files.get(target);
          if (!file) {
            if (files.size >= 200) {
              lose('pictures past the first 200');
              continue;
            }
            file = await addImage(
              new File([bytes as BlobPart], target.slice(target.lastIndexOf('/') + 1), {
                type: mime,
              }),
            );
            files.set(target, file);
          }
          const alpha = one(node, 'blipFill', 'blip', 'alphaModFix')?.attrs.amt;
          found.push({
            type: 'image',
            file,
            ...px(raw),
            crop,
            radius: rounding * Math.min(px(raw).width, px(raw).height),
            rotation: turned(xfrm),
            ...(alpha === undefined ? {} : { opacity: Number(alpha) / 100_000 }),
          });
        } else if (node.name === 'grpSp' && depth < 20) {
          const xfrm = one(properties, 'xfrm');
          const [off, ext, from, of] = ['off', 'ext', 'chOff', 'chExt'].map(
            (name) => one(xfrm, name)?.attrs,
          );
          const sx = Number(ext?.cx) / Number(of?.cx) || 1;
          const sy = Number(ext?.cy) / Number(of?.cy) || 1;
          if (xfrm?.attrs.flipH === '1' || xfrm?.attrs.flipV === '1')
            lose('the mirroring of groups');
          const first = found.length;
          const group = `g${index + 1}-${++grouped}`;
          await walk(
            node,
            (box) =>
              space({
                x: Number(off?.x ?? 0) + (box.x - Number(from?.x ?? 0)) * sx,
                y: Number(off?.y ?? 0) + (box.y - Number(from?.y ?? 0)) * sy,
                width: box.width * sx,
                height: box.height * sy,
              }),
            links,
            depth + 1,
          );
          const members = found.slice(first);
          const angle = turned(xfrm);
          const outer =
            angle && off && ext
              ? px(
                  space({
                    x: Number(off.x),
                    y: Number(off.y),
                    width: Number(ext.cx),
                    height: Number(ext.cy),
                  }),
                )
              : undefined;
          for (const item of members) {
            // A turned group turns each of its parts around its middle.
            if (outer) {
              const [cx, cy] = [outer.x + outer.width / 2, outer.y + outer.height / 2];
              const centre = turn(
                item.x! + item.width! / 2 - cx,
                item.y! + item.height! / 2 - cy,
                angle,
              );
              item.x = cx + centre.x - item.width! / 2;
              item.y = cy + centre.y - item.height! / 2;
              item.rotation = (item.rotation ?? 0) + angle;
            }
            item.groups = [group, ...(item.groups ?? [])];
          }
        } else if (node.name === 'graphicFrame') {
          const table = every(node, 'tbl')[0];
          const raw = boxOf(one(node, 'xfrm'), space);
          if (table && raw) {
            const cells = all(table, 'tr').map((tr) => all(tr, 'tc'));
            if (cells.flat().some((tc) => tc.attrs.gridSpan || tc.attrs.rowSpan))
              lose('merged cells');
            const rows = cells.map((row) =>
              row.map((tc) =>
                all(one(tc, 'txBody'), 'p')
                  .map((p) =>
                    every(p, 't')
                      .map((t) => t.text)
                      .join(''),
                  )
                  .join(' '),
              ),
            );
            const about = one(cells[0]?.[0], 'txBody', 'p', 'r', 'rPr');
            const head = one(table, 'tblPr')?.attrs.firstRow === '1';
            found.push({
              type: 'table',
              ...px(raw),
              rotation: 0,
              rows,
              header: head,
              size: (Number(about?.attrs.sz ?? 1800) / 100) * points,
              color: color(one(about, 'solidFill')) ?? ink,
              fill: (head && color(one(cells[0]?.[0], 'tcPr', 'solidFill'))) || 'none',
              stroke: color(one(cells[0]?.[0], 'tcPr', 'lnB', 'solidFill')) ?? 'none',
            });
          } else lose(every(node, 'chart').length ? 'charts' : 'SmartArt and embedded objects');
        } else if (node.name === 'AlternateContent' && depth < 20) {
          const fallback = one(node, 'Fallback');
          if (fallback) await walk(fallback, space, links, depth + 1);
          else lose('newer drawing features');
        }
      }
    };
    const tree = one(slide, 'cSld', 'spTree');
    if (tree) await walk(tree, (box) => box, relationsOf(part), 0);
    if (one(slide, 'timing', 'tnLst', 'par', 'cTn', 'childTnLst')) lose('animations');
    if (one(slide, 'transition')) lose('slide transitions');
    if ([layout, master].some((from) => all(one(from, 'cSld', 'spTree'), 'pic').length))
      lose('decoration from the slide master');

    const notesPart = related(part, 'notesSlide');
    const notes = all(one(read(notesPart), 'notes', 'cSld', 'spTree'), 'sp')
      .filter((shape) => one(shape, 'nvSpPr', 'nvPr', 'ph')?.attrs.type === 'body')
      .flatMap((shape) => all(one(shape, 'txBody'), 'p'))
      .map((p) =>
        every(p, 't')
          .map((t) => t.text)
          .join(''),
      )
      .join('\n')
      .trim();
    items.count += found.length;
    pages.push({
      id: `p${index + 1}`,
      name: one(slide, 'cSld')?.attrs.name || `Slide ${index + 1}`,
      width: 1280,
      height,
      background: background(slide) ?? background(layout) ?? background(master) ?? '#ffffff',
      ...(notes ? { notes } : {}),
      items: found as Item[],
    });
  }

  return {
    scene: decodeScene({ version: 1, kind: 'slides', theme: 'light', pages }),
    leftOut: [...lost].map(([what, many]) => (many > 1 ? `${what}: ${many}` : what)),
  };
}
