// What the side panel shows: the settings of the selection and the list of items.
import {
  alignments,
  allHave,
  chartRows,
  formatRows,
  colorTokens,
  fonts,
  framePresets,
  resolveColor,
  type Alignment,
  type Item,
  type Page,
  type Scene,
  type TextItem,
  units,
} from '@maxelle/core';
import { escapeText } from '@maxelle/design-system';

export const itemLabel = (item: Item): string =>
  item.name ||
  (item.type === 'text'
    ? item.text.replace(/\s+/g, ' ').trim().slice(0, 40) || 'Empty text'
    : item.type === 'image'
      ? 'Image'
      : item.type === 'table'
        ? 'Table'
        : item.type === 'chart'
          ? 'Chart'
          : { rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow' }[item.shape]);

export const alignLabels: Readonly<Record<Alignment, [string, string]>> = {
  left: ['Align left', 'M4 4v16M8 8h10M8 15h6'],
  center: ['Align centres', 'M12 4v16M6 8h12M8 15h8'],
  right: ['Align right', 'M20 4v16M6 8h10M10 15h6'],
  top: ['Align top', 'M4 4h16M8 8v10M15 8v6'],
  middle: ['Align middles', 'M4 12h16M8 6v12M15 8v8'],
  bottom: ['Align bottom', 'M4 20h16M8 6v10M15 10v6'],
  'space-across': ['Space evenly across', 'M4 4v16M20 4v16M12 8v8'],
  'space-down': ['Space evenly down', 'M4 4h16M4 20h16M8 12h8'],
};
export const drawn = (path: string) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;

const number = (key: string, label: string, value: number, extra = '') =>
  `<label class="scn-number"><span>${label}</span><input type="number" data-field="${key}" value="${Math.round(value * 100) / 100}" ${extra}></label>`;
const pick = (
  key: string,
  label: string,
  value: string,
  options: readonly (readonly [string, string])[],
) =>
  `<label class="scn-pick"><span>${label}</span><select class="jx-select__control" data-field="${key}">${options
    .map(([id, name]) => `<option value="${id}"${id === value ? ' selected' : ''}>${name}</option>`)
    .join('')}</select></label>`;
const press = (key: string, value: string, label: string, on: boolean, inner: string) =>
  `<button type="button" class="scn-tool" data-field="${key}" data-value="${value}" aria-label="${label}" title="${label}" aria-pressed="${on}">${inner}</button>`;
const act = (action: string, label: string, inner: string) =>
  `<button type="button" class="scn-tool" data-act="${action}" aria-label="${label}" title="${label}">${inner}</button>`;

function colors(scene: Scene, key: string, label: string, value: string, none: boolean): string {
  const names = [...(none ? ['none'] : []), ...colorTokens.filter((name) => name !== 'on-accent')];
  const hex = resolveColor(value, scene.theme);
  return (
    `<fieldset class="scn-colors"><legend>${label}</legend>` +
    names
      .map(
        (name) =>
          `<button type="button" class="scn-swatch" data-field="${key}" data-value="${name}" aria-pressed="${name === value}" aria-label="${label}: ${name}" title="${name}" style="--swatch:${resolveColor(name, scene.theme)}"></button>`,
      )
      .join('') +
    `<input type="color" data-field="${key}" aria-label="${label}: own colour" value="${hex === 'none' ? '#808080' : hex}"></fieldset>`
  );
}

export function propertiesView(scene: Scene, page: Page, items: readonly Item[]): string {
  const [item] = items;
  const slides = scene.kind === 'slides';
  if (!item)
    return (
      `<h2>${slides ? 'Slide' : 'Frame'}</h2>` +
      `<label class="scn-pick"><span>Name</span><input class="jx-input" data-field="page.name" maxlength="200" value="${escapeText(page.name)}"></label>` +
      (slides
        ? ''
        : `<div class="scn-grid">${number('page.width', 'W', page.width, 'min="16" aria-label="Frame width"')}${number('page.height', 'H', page.height, 'min="16" aria-label="Frame height"')}</div>` +
          pick('page.preset', 'Size', '', [
            ['', 'Choose a size'],
            ...framePresets.map(({ name }) => [name, name] as const),
          ])) +
      colors(scene, 'page.background', 'Background', page.background, false)
    );
  const one = items.length === 1;
  const all = <T extends Item['type']>(type: T) =>
    items.every((entry) => entry.type === type) ? (item as Extract<Item, { type: T }>) : undefined;
  const text = all('text');
  const shape = all('shape');
  const image = one ? all('image') : undefined;
  const table = one ? all('table') : undefined;
  const chart = one ? all('chart') : undefined;
  const row = (inner: string, label: string) =>
    `<div class="scn-row" role="group" aria-label="${label}">${inner}</div>`;
  return (
    `<h2>${one ? escapeText(itemLabel(item)) : `${items.length} items`}</h2>` +
    (one
      ? `<div class="scn-grid">${number('x', 'X', item.x)}${number('y', 'Y', item.y)}${number('width', 'W', item.width, 'min="1" aria-label="Width"')}${number('height', 'H', item.height, 'min="1" aria-label="Height"')}${number('rotation', 'Turn', item.rotation, 'aria-label="Rotation in degrees"')}${number('opacity', 'Opacity', (item.opacity ?? 1) * 100, 'min="0" max="100" aria-label="Opacity in percent"')}</div>`
      : `<div class="scn-grid">${number('turn-by', 'Turn by', 0, 'aria-label="Turn all of them by degrees"')}</div>`) +
    (image
      ? `<div class="scn-grid">${pick('fit', 'Fit', image.fit ?? '', [
          ['', 'Stretch'],
          ['fill', 'Fill'],
          ['fit', 'Fit'],
        ])}${number('radius', 'Corner', image.radius ?? 0, 'min="0" aria-label="Corner radius"')}</div>` +
        `<div class="scn-grid">${(['Left', 'Top', 'Right', 'Bottom'] as const)
          .map((side, i) =>
            number(
              `crop.${i}`,
              side,
              (image.crop?.[i] ?? 0) * 100,
              `min="0" max="95" aria-label="Cut from the ${side.toLowerCase()} in percent"`,
            ),
          )
          .join('')}</div>` +
        row(act('crop', 'Crop', drawn('M7 3v14h14M3 7h14v14')), 'Picture')
      : '') +
    (table || chart
      ? `<label class="scn-data"><span>Data</span><textarea class="jx-input" data-field="data" rows="7" spellcheck="false">${escapeText(formatRows(table ? table.rows : chartRows(chart!)))}</textarea><small>One row a line, cells apart by | or tabs.${chart ? ' A first row of words names the series.' : ''}</small></label>` +
        (table
          ? row(
              press(
                'header',
                String(!table.header),
                'Header row',
                table.header,
                drawn('M4 5h16v14H4zM4 10h16'),
              ),
              'Table',
            )
          : pick('chart', 'Kind', chart!.chart, [
              ['bar', 'Bars'],
              ['line', 'Lines'],
            ])) +
        `<div class="scn-grid">${number('size', 'Size', (table ?? chart!).size, 'min="4" max="200"')}</div>` +
        colors(scene, 'color', 'Text', (table ?? chart!).color, false) +
        (table
          ? colors(scene, 'fill', 'Header fill', table.fill, true) +
            colors(scene, 'stroke', 'Rows', table.stroke, true)
          : '')
      : '') +
    (text
      ? `<div class="scn-grid">${pick(
          'font',
          'Font',
          text.font,
          Object.entries(fonts).map(([id, face]) => [id, face.office] as const),
        )}${number('size', 'Size', text.size, 'min="4" max="800"')}</div>` +
        row(
          press('bold', String(!text.bold), 'Bold', text.bold, '<b>B</b>') +
            press('italic', String(!text.italic), 'Italic', text.italic, '<em>I</em>') +
            press(
              'bullets',
              String(!text.bullets),
              'Bulleted list',
              text.bullets,
              drawn('M9 7h11M9 12h11M9 17h11M4 7h.01M4 12h.01M4 17h.01'),
            ) +
            (['left', 'center', 'right'] as const)
              .map((side) =>
                press(
                  'align',
                  side,
                  `Text ${side}`,
                  text.align === side,
                  drawn(
                    side === 'left'
                      ? 'M4 7h16M4 12h10M4 17h13'
                      : side === 'center'
                        ? 'M4 7h16M7 12h10M5 17h14'
                        : 'M4 7h16M10 12h10M7 17h13',
                  ),
                ),
              )
              .join(''),
          'Text style',
        ) +
        pick('valign', 'Height', text.valign, [
          ['top', 'Top'],
          ['middle', 'Middle'],
          ['bottom', 'Bottom'],
        ]) +
        colors(scene, 'color', 'Text', text.color, false) +
        colors(scene, 'fill', 'Behind', text.fill, true)
      : '') +
    (shape
      ? (shape.shape === 'line' || shape.shape === 'arrow'
          ? ''
          : colors(scene, 'fill', 'Fill', shape.fill, true)) +
        colors(scene, 'stroke', 'Line', shape.stroke, true) +
        `<div class="scn-grid">${number('strokeWidth', 'Line', shape.strokeWidth, 'min="0" max="200" aria-label="Line width"')}${shape.shape === 'rect' ? number('radius', 'Corner', shape.radius, 'min="0"') : ''}</div>`
      : '') +
    row(
      alignments
        .filter((how) => items.length > 2 || !how.startsWith('space'))
        .map((how) =>
          act(
            `align:${how}`,
            alignLabels[how][0] + (one ? (slides ? ' of the slide' : ' of the frame') : ''),
            drawn(alignLabels[how][1]),
          ),
        )
        .join(''),
      'Align',
    ) +
    row(
      act('front', 'Bring to front', drawn('M8 8h12v12H8zM4 16V4h12')) +
        act('forward', 'Bring forward', drawn('M12 19V6M7 11l5-5 5 5')) +
        act('backward', 'Send backward', drawn('M12 5v13M7 13l5 5 5-5')) +
        act('back', 'Send to back', drawn('M4 4h12v12H4zM20 8v12H8')) +
        (units(items).length > 1
          ? act('group', 'Group', drawn('M4 4h7v7H4zM13 13h7v7h-7zM4 15v5h5M20 9V4h-5'))
          : '') +
        (items.some((item) => item.groups?.length)
          ? act('ungroup', 'Ungroup', drawn('M3 3h8v8H3zM13 13h8v8h-8z'))
          : '') +
        act('duplicate', 'Duplicate', drawn('M5 5h14v14H5zM12 9v6M9 12h6')) +
        act('delete', 'Delete', drawn('M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13')),
      'Arrange',
    )
  );
}

/** What the panel offers while words are being written. */
export function wordsView(scene: Scene, item: TextItem, [a, b]: [number, number]): string {
  const [from, to] = a === b ? [0, item.text.length] : [a, b];
  const word = (key: string, label: string, inner: string, extra = '') =>
    `<button type="button" class="scn-tool" data-word="${key}" aria-label="${label}" title="${label}" ${extra}>${inner}</button>`;
  return (
    '<h2>Selected words</h2><div class="scn-row" role="group" aria-label="Style of the words">' +
    word('bold', 'Bold', '<b>B</b>', `aria-pressed="${allHave(item, from, to, 'bold')}"`) +
    word('italic', 'Italic', '<em>I</em>', `aria-pressed="${allHave(item, from, to, 'italic')}"`) +
    '</div><fieldset class="scn-colors"><legend>Colour</legend>' +
    colorTokens
      .filter((name) => name !== 'on-accent')
      .map(
        (name) =>
          `<button type="button" class="scn-swatch" data-word="color" data-color="${name}" aria-label="Colour: ${name}" title="${name}" style="--swatch:${resolveColor(name, scene.theme)}"></button>`,
      )
      .join('') +
    `<input type="color" data-words="color" aria-label="Own colour" value="${resolveColor(item.color, scene.theme)}"></fieldset>` +
    `<label class="scn-number"><span>Size</span><input type="number" data-words="size" min="4" max="800" value="${item.size}" aria-label="Size of the words"></label>` +
    `<label class="scn-pick"><span>Link</span><input class="jx-input" data-words="link" type="url" placeholder="https://" maxlength="2000" value="${escapeText(item.runs?.find((run) => run.link && run.start < to && run.end > from)?.link ?? '')}"></label>` +
    '<div class="scn-row" role="group" aria-label="Link">' +
    word('link', 'Add link', 'Add link') +
    word('unlink', 'Remove link', 'Remove link') +
    '</div>'
  );
}

/** The topmost item comes first, as it lies on the page. A group heads its parts. */
export function layersView(page: Page, selected: ReadonlySet<string>, active: string): string {
  const rows: string[] = [];
  const row = (key: string, on: boolean, depth: number, name: string, kind: string) =>
    rows.push(
      `<li role="option" data-layer="${key}" aria-selected="${on}" tabindex="${key === active ? 0 : -1}"${depth ? ` style="padding-left:${8 + depth * 14}px"` : ''}><span>${escapeText(name)}</span><small>${kind}</small></li>`,
    );
  const walk = (items: readonly Item[], depth: number) => {
    for (const unit of units(items, depth).toReversed()) {
      const group = unit[0]!.groups?.[depth];
      if (group === undefined) {
        const item = unit[0]!;
        const kind = item.type === 'shape' ? item.shape : item.type;
        row(item.id, selected.has(item.id), depth, itemLabel(item), kind);
      } else {
        const on = unit.every((item) => selected.has(item.id));
        row(group, on, depth, `Group of ${unit.length}`, 'group');
        walk(unit, depth + 1);
      }
    }
  };
  walk(page.items, 0);
  // One row can always be reached by the keyboard.
  const list = rows.join('');
  return list.includes('tabindex="0"') ? list : list.replace('tabindex="-1"', 'tabindex="0"');
}
