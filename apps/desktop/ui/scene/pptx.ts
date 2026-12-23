// A presentation as a PowerPoint file, with text and shapes that stay editable.
import { strToU8, zipSync, type Zippable } from 'fflate';
import {
  around,
  bounds,
  bulletIndent,
  placedParts,
  type Box,
  imageFrame,
  fonts,
  resolveColor,
  textPadding,
  textSpans,
  themes,
  turn,
  units,
  xml,
  type Item,
  type Page,
  type Scene,
} from '@maxelle/core';
import { measureText } from './fonts.js';

export interface Picture {
  data: Uint8Array;
  /** png, jpeg or gif. */
  type: string;
}

const emu = 9525;
const main = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const pml = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packages = 'http://schemas.openxmlformats.org/package/2006/relationships';
const office = 'application/vnd.openxmlformats-officedocument.';
const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const names = `xmlns:a="${main}" xmlns:r="${rel}" xmlns:p="${pml}"`;

const relations = (list: readonly (readonly [string, string])[]) =>
  `${head}<Relationships xmlns="${packages}">${list
    .map(
      ([type, target], index) =>
        `<Relationship Id="rId${index + 1}" Type="${rel}/${type}" Target="${target}"/>`,
    )
    .join('')}</Relationships>`;

const tree = (inner: string) =>
  `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:spTree>`;

interface Fit {
  scale: number;
  x: number;
  y: number;
}

export function pptxBytes(scene: Scene, pictures: ReadonlyMap<string, Picture>): Uint8Array {
  const first = scene.pages[0]!;
  const width = Math.round(first.width * emu);
  const height = Math.round(first.height * emu);
  const color = (value: string, opacity = 1) => {
    const hex = resolveColor(value, scene.theme);
    if (hex === 'none') return '<a:noFill/>';
    const alpha = opacity < 1 ? `<a:alpha val="${Math.round(opacity * 100_000)}"/>` : '';
    return `<a:solidFill><a:srgbClr val="${hex.slice(1).toUpperCase()}">${alpha}</a:srgbClr></a:solidFill>`;
  };
  const files: Zippable = {};
  const put = (name: string, content: string) => (files[name] = strToU8(content));
  const media = new Map<string, string>();
  const types: string[] = [];
  const type = (part: string, kind: string) =>
    types.push(`<Override PartName="/${part}" ContentType="${office}${kind}+xml"/>`);

  const transform = (item: Item, fit: Fit) =>
    `<a:xfrm${item.rotation ? ` rot="${Math.round(item.rotation * 60_000)}"` : ''}><a:off x="${Math.round((fit.x + item.x * fit.scale) * emu)}" y="${Math.round((fit.y + item.y * fit.scale) * emu)}"/><a:ext cx="${Math.round(item.width * fit.scale * emu)}" cy="${Math.round(item.height * fit.scale * emu)}"/></a:xfrm>`;

  // A line is written by its two ends, which every program reads the same way.
  const ends = (item: Item, fit: Fit) => {
    const half = turn(item.width / 2, 0, item.rotation);
    const at = (value: number) => Math.round(value * emu);
    const x = at(fit.x + (item.x + item.width / 2 - Math.abs(half.x)) * fit.scale);
    const y = at(fit.y + (item.y + item.height / 2 - Math.abs(half.y)) * fit.scale);
    const flips = `${half.x < -1e-6 ? ' flipH="1"' : ''}${half.y < -1e-6 ? ' flipV="1"' : ''}`;
    return `<a:xfrm${flips}><a:off x="${x}" y="${y}"/><a:ext cx="${at(Math.abs(half.x) * 2 * fit.scale)}" cy="${at(Math.abs(half.y) * 2 * fit.scale)}"/></a:xfrm>`;
  };

  function grouped(id: number, name: string, box: Box, fit: Fit, parts: string): string {
    const at = (value: number) => Math.round(value * emu);
    // The parts keep their places on the slide, so both spaces of the group are the same.
    const off = `x="${at(fit.x + box.x * fit.scale)}" y="${at(fit.y + box.y * fit.scale)}"`;
    const size = `cx="${at(box.width * fit.scale)}" cy="${at(box.height * fit.scale)}"`;
    return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off ${off}/><a:ext ${size}/><a:chOff ${off}/><a:chExt ${size}/></a:xfrm></p:grpSpPr>${parts}</p:grpSp>`;
  }

  function shape(
    item: Item,
    id: number,
    fit: Fit,
    links: Map<string, string>,
    addresses: Map<string, string>,
  ): string {
    const name = xml(item.name ?? `${item.type} ${id}`);
    const opacity = item.opacity ?? 1;
    if (item.type === 'chart') {
      // A chart leaves as the shapes and words it is drawn with.
      const parts = placedParts(item, measureText);
      let inner = id;
      const shapes = parts
        .map((part) => shape(part, ++inner * 1000 + id, fit, links, addresses))
        .join('');
      return grouped(id, name, around(parts.map(bounds)), fit, shapes);
    }
    if (item.type === 'table') {
      const at = (value: number) => Math.round(value * emu);
      const columns = item.rows[0]!.length;
      const column = at((item.width * fit.scale) / columns);
      const height = at((item.height * fit.scale) / item.rows.length);
      const size = Math.max(100, Math.round(item.size * fit.scale * 75));
      const inset = at(item.size * 0.4 * fit.scale);
      const edge = (tag: string, on: boolean) =>
        `<a:${tag} w="${at(fit.scale)}">${on && item.stroke !== 'none' ? color(item.stroke, opacity) : '<a:noFill/>'}</a:${tag}>`;
      const rows = item.rows.map((row, r) => {
        const head = item.header && r === 0;
        const cells = row.map(
          (value) =>
            `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="${size}" b="${+head}" dirty="0">${color(item.color, opacity)}<a:latin typeface="${fonts[item.font].office}"/></a:rPr><a:t>${xml(value)}</a:t></a:r></a:p></a:txBody><a:tcPr marL="${inset}" marR="${inset}" marT="0" marB="0" anchor="ctr">${edge('lnL', false)}${edge('lnR', false)}${edge('lnT', false)}${edge('lnB', true)}${head && item.fill !== 'none' ? color(item.fill, opacity) : '<a:noFill/>'}</a:tcPr></a:tc>`,
        );
        return `<a:tr h="${height}">${cells.join('')}</a:tr>`;
      });
      const x = at(fit.x + item.x * fit.scale);
      const y = at(fit.y + item.y * fit.scale);
      return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${name}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${column * columns}" cy="${height * item.rows.length}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr${item.header ? ' firstRow="1"' : ''}/><a:tblGrid>${`<a:gridCol w="${column}"/>`.repeat(columns)}</a:tblGrid>${rows.join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    }
    if (item.type === 'image') {
      const picture = pictures.get(item.file);
      if (!picture) return '';
      let part = media.get(item.file);
      if (!part) {
        part = `image${media.size + 1}.${picture.type}`;
        media.set(item.file, part);
        files['ppt/media/' + part] = [picture.data, { level: 0 }];
      }
      const link = links.get(part) ?? `rId${links.size + 10}`;
      links.set(part, link);
      const { visible, source } = imageFrame(item);
      const fraction = (value: number) => Math.round(value * 100_000);
      const crop = Object.entries({
        l: fraction((visible.x - source.x) / source.width),
        t: fraction((visible.y - source.y) / source.height),
        r: fraction((source.x + source.width - visible.x - visible.width) / source.width),
        b: fraction((source.y + source.height - visible.y - visible.height) / source.height),
      })
        .filter(([, value]) => value !== 0)
        .map(([side, value]) => ` ${side}="${value}"`)
        .join('');
      // The picture takes the place of what is seen, turned around the middle of the item.
      const off = turn(
        visible.x + visible.width / 2 - item.width / 2,
        visible.y + visible.height / 2 - item.height / 2,
        item.rotation,
      );
      const seen = {
        ...item,
        x: item.x + item.width / 2 + off.x - visible.width / 2,
        y: item.y + item.height / 2 + off.y - visible.height / 2,
        width: visible.width,
        height: visible.height,
      };
      const radius = Math.min(item.radius ?? 0, visible.width / 2, visible.height / 2);
      const geometry = radius
        ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${fraction(radius / Math.min(visible.width, visible.height))}"/></a:avLst></a:prstGeom>`
        : '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
      return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${link}">${opacity < 1 ? `<a:alphaModFix amt="${Math.round(opacity * 100_000)}"/>` : ''}</a:blip>${crop ? `<a:srcRect${crop}/>` : ''}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${transform(seen, fit)}${geometry}</p:spPr></p:pic>`;
    }
    if (item.type === 'shape') {
      const line =
        item.stroke === 'none' || !item.strokeWidth
          ? '<a:ln><a:noFill/></a:ln>'
          : `<a:ln w="${Math.round(item.strokeWidth * fit.scale * emu)}">${color(item.stroke, opacity)}${item.shape === 'arrow' ? '<a:tailEnd type="triangle"/>' : ''}</a:ln>`;
      const open = item.shape === 'line' || item.shape === 'arrow';
      const round = item.shape === 'rect' && item.radius > 0;
      const preset = open
        ? 'line'
        : item.shape === 'ellipse'
          ? 'ellipse'
          : round
            ? 'roundRect'
            : 'rect';
      const guides = round
        ? `<a:gd name="adj" fmla="val ${Math.round((Math.min(item.radius, item.width / 2, item.height / 2) / Math.min(item.width, item.height)) * 100_000)}"/>`
        : '';
      const body = `<p:spPr>${open ? ends(item, fit) : transform(item, fit)}<a:prstGeom prst="${preset}"><a:avLst>${guides}</a:avLst></a:prstGeom>${open ? '' : color(item.fill, opacity)}${line}</p:spPr>`;
      return open
        ? `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>${body}</p:cxnSp>`
        : `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>${body}</p:sp>`;
    }
    const size = item.size * fit.scale;
    const pad = Math.round(textPadding(item) * fit.scale * emu);
    const indent = Math.round(bulletIndent(size) * emu);
    const face = `<a:latin typeface="${fonts[item.font].office}"/>`;
    const points = (value: number) => Math.max(100, Math.round(value * fit.scale * 75));
    let at = 0;
    const paragraphs = item.text
      .split('\n')
      .map((line) => {
        const spans = textSpans(item, at, at + line.length);
        at += line.length + 1;
        const bullet = item.bullets && !!line;
        const tallest = spans.length ? Math.max(...spans.map((span) => span.size)) : item.size;
        const properties = `<a:pPr algn="${{ left: 'l', center: 'ctr', right: 'r' }[item.align]}"${bullet ? ` marL="${indent}" indent="${-indent}"` : ''}><a:lnSpc><a:spcPts val="${Math.round(tallest * fit.scale * item.lineHeight * 75)}"/></a:lnSpc>${bullet ? '<a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>' : '<a:buNone/>'}</a:pPr>`;
        if (!line)
          return `<a:p>${properties}<a:endParaRPr lang="en-US" sz="${points(item.size)}" b="${+item.bold}" i="${+item.italic}" dirty="0">${face}</a:endParaRPr></a:p>`;
        const runs = spans.map((span) => {
          let link = '';
          if (span.link) {
            const known = addresses.get(span.link) ?? `rId${addresses.size + 100}`;
            addresses.set(span.link, known);
            link = `<a:hlinkClick r:id="${known}"/>`;
          }
          return `<a:r><a:rPr lang="en-US" sz="${points(span.size)}" b="${+span.bold}" i="${+span.italic}"${span.link ? ' u="sng"' : ''} dirty="0">${color(span.color, opacity)}${face}${link}</a:rPr><a:t>${xml(span.text)}</a:t></a:r>`;
        });
        return `<a:p>${properties}${runs.join('')}</a:p>`;
      })
      .join('');
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${transform(item, fit)}<a:prstGeom prst="${item.fill === 'none' ? 'rect' : 'roundRect'}"><a:avLst/></a:prstGeom>${color(item.fill, opacity)}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="${pad}" tIns="${pad}" rIns="${pad}" bIns="${pad}" anchor="${{ top: 't', middle: 'ctr', bottom: 'b' }[item.valign]}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
  }

  const noted = scene.pages.some((page) => page.notes);
  scene.pages.forEach((page: Page, index) => {
    const number = index + 1;
    const scale = Math.min(first.width / page.width, first.height / page.height);
    const fit = {
      scale,
      x: (first.width - page.width * scale) / 2,
      y: (first.height - page.height * scale) / 2,
    };
    const links = new Map<string, string>();
    const addresses = new Map<string, string>();
    let next = 1;
    const nested = (items: readonly Item[], depth: number): string =>
      units(items, depth)
        .map((unit) => {
          if (unit[0]!.groups?.[depth] === undefined)
            return shape(unit[0]!, ++next, fit, links, addresses);
          const id = ++next;
          const parts = nested(unit, depth + 1);
          return grouped(id, `Group ${id}`, around(unit.map(bounds)), fit, parts);
        })
        .join('');
    const shapes = nested(page.items, 0);
    put(
      `ppt/slides/slide${number}.xml`,
      `${head}<p:sld ${names}><p:cSld name="${xml(page.name)}"><p:bg><p:bgPr>${color(page.background)}<a:effectLst/></p:bgPr></p:bg>${tree(shapes)}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    );
    const list: [string, string][] = [['slideLayout', '../slideLayouts/slideLayout1.xml']];
    if (page.notes) list.push(['notesSlide', `../notesSlides/notesSlide${number}.xml`]);
    const pictureLinks = [...links]
      .map(
        ([part, id]) => `<Relationship Id="${id}" Type="${rel}/image" Target="../media/${part}"/>`,
      )
      .join('');
    const webLinks = [...addresses]
      .map(
        ([address, id]) =>
          `<Relationship Id="${id}" Type="${rel}/hyperlink" Target="${xml(address)}" TargetMode="External"/>`,
      )
      .join('');
    put(
      `ppt/slides/_rels/slide${number}.xml.rels`,
      relations(list).replace('</Relationships>', pictureLinks + webLinks + '</Relationships>'),
    );
    type(`ppt/slides/slide${number}.xml`, 'presentationml.slide');
    if (!page.notes) return;
    const text = page.notes
      .split('\n')
      .map(
        (line) =>
          `<a:p>${line ? `<a:r><a:rPr lang="en-US" dirty="0"/><a:t>${xml(line)}</a:t></a:r>` : ''}</a:p>`,
      )
      .join('');
    put(
      `ppt/notesSlides/notesSlide${number}.xml`,
      `${head}<p:notes ${names}><p:cSld>${tree(`<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${text}</p:txBody></p:sp>`)}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`,
    );
    put(
      `ppt/notesSlides/_rels/notesSlide${number}.xml.rels`,
      relations([
        ['notesMaster', '../notesMasters/notesMaster1.xml'],
        ['slide', `../slides/slide${number}.xml`],
      ]),
    );
    type(`ppt/notesSlides/notesSlide${number}.xml`, 'presentationml.notesSlide');
  });

  const look = themes[scene.theme].colors;
  const rgb = (value: string) => `<a:srgbClr val="${value.slice(1).toUpperCase()}"/>`;
  const scheme = Object.entries({
    dk1: '#000000',
    lt1: '#ffffff',
    dk2: look.background,
    lt2: look.surface,
    accent1: look.accent,
    accent2: look.muted,
    accent3: look.ink,
    accent4: '#5b7db1',
    accent5: '#7a9e7e',
    accent6: '#b07a6a',
    hlink: '#0563c1',
    folHlink: '#954f72',
  })
    .map(([name, value]) => `<a:${name}>${rgb(value)}</a:${name}>`)
    .join('');
  const face = (name: string) =>
    `<a:latin typeface="${name}"/><a:ea typeface=""/><a:cs typeface=""/>`;
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const theme = `${head}<a:theme xmlns:a="${main}" name="Maxelle"><a:themeElements><a:clrScheme name="Maxelle">${scheme}</a:clrScheme><a:fontScheme name="Maxelle"><a:majorFont>${face(fonts[themes[scene.theme].heading.font].office)}</a:majorFont><a:minorFont>${face(fonts[themes[scene.theme].body].office)}</a:minorFont></a:fontScheme><a:fmtScheme name="Maxelle"><a:fillStyleLst>${solid.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${`<a:ln w="9525">${solid}</a:ln>`.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${solid.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
  const map =
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';

  put('ppt/theme/theme1.xml', theme);
  type('ppt/theme/theme1.xml', 'theme');
  put(
    'ppt/slideMasters/slideMaster1.xml',
    `${head}<p:sldMaster ${names}><p:cSld>${tree('')}</p:cSld>${map}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
  );
  put(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    relations([
      ['slideLayout', '../slideLayouts/slideLayout1.xml'],
      ['theme', '../theme/theme1.xml'],
    ]),
  );
  type('ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster');
  put(
    'ppt/slideLayouts/slideLayout1.xml',
    `${head}<p:sldLayout ${names} type="blank"><p:cSld name="Blank">${tree('')}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
  );
  put(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    relations([['slideMaster', '../slideMasters/slideMaster1.xml']]),
  );
  type('ppt/slideLayouts/slideLayout1.xml', 'presentationml.slideLayout');

  const list: [string, string][] = [
    ['slideMaster', 'slideMasters/slideMaster1.xml'],
    ['theme', 'theme/theme1.xml'],
    ...scene.pages.map((_, index): [string, string] => ['slide', `slides/slide${index + 1}.xml`]),
  ];
  let notesMaster = '';
  if (noted) {
    list.push(['notesMaster', 'notesMasters/notesMaster1.xml']);
    notesMaster = `<p:notesMasterIdLst><p:notesMasterId r:id="rId${list.length}"/></p:notesMasterIdLst>`;
    put(
      'ppt/notesMasters/notesMaster1.xml',
      `${head}<p:notesMaster ${names}><p:cSld>${tree('')}</p:cSld>${map}</p:notesMaster>`,
    );
    put(
      'ppt/notesMasters/_rels/notesMaster1.xml.rels',
      relations([['theme', '../theme/theme2.xml']]),
    );
    put('ppt/theme/theme2.xml', theme);
    type('ppt/theme/theme2.xml', 'theme');
    type('ppt/notesMasters/notesMaster1.xml', 'presentationml.notesMaster');
  }
  put(
    'ppt/presentation.xml',
    `${head}<p:presentation ${names}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${notesMaster}<p:sldIdLst>${scene.pages.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${width}" cy="${height}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  );
  put('ppt/_rels/presentation.xml.rels', relations(list));
  type('ppt/presentation.xml', 'presentationml.presentation.main');
  put('_rels/.rels', relations([['officeDocument', 'ppt/presentation.xml']]));
  put(
    '[Content_Types].xml',
    `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/>${types.join('')}</Types>`,
  );
  return zipSync(files);
}
