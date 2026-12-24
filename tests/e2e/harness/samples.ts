/** Files a person brings, made here so no binary is kept in the repository. */
import { deflateSync, crc32 } from 'node:zlib';
import { zipSync } from 'fflate';

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
  return out;
};
/** Four coloured squares. */
export function picture(width = 240, height = 120): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const colors = [
    [220, 70, 60],
    [60, 140, 220],
    [70, 170, 90],
    [240, 180, 40],
  ];
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      rows.set(
        colors[(y * 2 >= height ? 2 : 0) + (x * 2 >= width ? 1 : 0)]!,
        y * (width * 3 + 1) + 1 + x * 3,
      );
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const ns =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`;

const run = (text: string, props = '') =>
  `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (runs: string, props = '') =>
  `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${runs}</w:p>`;
const styled = (style: string, text: string) => para(run(text), `<w:pStyle w:val="${style}"/>`);
const item = (text: string, list: number) =>
  para(run(text), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${list}"/></w:numPr>`);

const cell = (text: string, fill?: string, bold?: boolean) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}</w:tcPr>${para(run(text, bold ? '<w:b/>' : ''))}</w:tc>`;
const table = (() => {
  const side = (name: string) => `<w:${name} w:val="single" w:sz="6" w:color="555555"/>`;
  const rows = [
    ['Miasto', 'Osoby', 'Koszt'],
    ['Łódź', '12', '1 200 zł'],
    ['Gdańsk', '7', '840 zł'],
  ];
  return `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side).join('')}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows.map((row, at) => `<w:tr>${row.map((text) => cell(text, at ? undefined : 'DDE8F8', !at)).join('')}</w:tr>`).join('')}</w:tbl>`;
})();

const drawing = `<w:r><w:drawing><wp:inline><wp:extent cx="2286000" cy="1143000"/><wp:docPr id="1" name="Chart"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="chart.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rPicture"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2286000" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

const heading = (id: string, name: string, size: number, color: string) =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="${name.slice(-1) === '1' ? 0 : 1}"/></w:pPr><w:rPr><w:rFonts w:ascii="Cambria" w:hAnsi="Cambria"/><w:b/><w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr></w:style>`;
const level = (format: string, text: string) =>
  `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>`;

const filler = Array.from({ length: 22 }, (_, at) =>
  para(
    run(
      `Akapit ${at + 1}. Zażółć gęślą jaźń, a potem sprawdź, czy wiersze łamią się tak samo jak w edytorze i czy żadne słowo nie ucieka poza margines strony.`,
    ),
    at % 5 === 0 ? '<w:jc w:val="both"/>' : '',
  ),
).join('');

/** Two pages with headings, lists, a table, colours, a picture, a header and page numbers. */
export function wordFile(): Buffer {
  const body = [
    styled('Heading1', 'Plan wyjazdu: Łódź i Gdańsk'),
    para(
      run('To jest zwykły tekst z ') +
        run('pogrubieniem', '<w:b/>') +
        run(', ') +
        run('kursywą', '<w:i/>') +
        run(', ') +
        run('czerwonym słowem', '<w:color w:val="C00000"/>') +
        run(', ') +
        run('podkreśleniem', '<w:u w:val="single"/>') +
        run(', ') +
        run('przekreśleniem', '<w:strike/>') +
        run(' i ') +
        run('zaznaczeniem', '<w:highlight w:val="yellow"/>') +
        run('. ') +
        `<w:hyperlink r:id="rLink">${run('Strona projektu', '<w:color w:val="0563C1"/><w:u w:val="single"/>')}</w:hyperlink>`,
    ),
    styled('Heading2', 'Do zrobienia'),
    item('Zarezerwować pociąg', 1),
    item('Wysłać zaproszenia', 1),
    item('Najpierw budżet', 2),
    item('Potem hotel', 2),
    styled('Heading2', 'Koszty'),
    table,
    para(drawing, '<w:jc w:val="center"/>'),
    filler,
    para(run('Koniec dokumentu.', '<w:sz w:val="32"/>'), '<w:jc w:val="right"/>'),
    `<w:sectPr><w:headerReference w:type="default" r:id="rHeader"/><w:footerReference w:type="default" r:id="rFooter"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`,
  ].join('');
  const field = (code: string) => `<w:fldSimple w:instr=" ${code} ">${run('1')}</w:fldSimple>`;
  const types = xml(
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${[
      ['/word/document.xml', 'document.main'],
      ['/word/styles.xml', 'styles'],
      ['/word/numbering.xml', 'numbering'],
      ['/word/header1.xml', 'header'],
      ['/word/footer1.xml', 'footer'],
    ]
      .map(
        ([name, type]) =>
          `<Override PartName="${name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`,
      )
      .join('')}</Types>`,
  );
  const relations = (list: [string, string, string, string?][]) =>
    xml(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target, mode]) => `<Relationship Id="${id}" Type="${rel}/${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`).join('')}</Relationships>`,
    );
  const files: Record<string, string | Buffer> = {
    '[Content_Types].xml': types,
    '_rels/.rels': relations([['r1', 'officeDocument', 'word/document.xml']]),
    'word/_rels/document.xml.rels': relations([
      ['rStyles', 'styles', 'styles.xml'],
      ['rNumbering', 'numbering', 'numbering.xml'],
      ['rHeader', 'header', 'header1.xml'],
      ['rFooter', 'footer', 'footer1.xml'],
      ['rPicture', 'image', 'media/chart.png'],
      ['rLink', 'hyperlink', 'https://example.com/plan', 'External'],
    ]),
    'word/document.xml': xml(`<w:document ${ns}><w:body>${body}</w:body></w:document>`),
    'word/styles.xml': xml(
      `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${heading('Heading1', 'heading 1', 36, '1F3864')}${heading('Heading2', 'heading 2', 28, '2E74B5')}</w:styles>`,
    ),
    'word/numbering.xml': xml(
      `<w:numbering ${ns}><w:abstractNum w:abstractNumId="0">${level('bullet', '•')}</w:abstractNum><w:abstractNum w:abstractNumId="1">${level('decimal', '%1.')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
    ),
    'word/header1.xml': xml(
      `<w:hdr ${ns}>${para(run('Maxelle: nagłówek dokumentu', '<w:color w:val="808080"/>'), '<w:jc w:val="right"/>')}</w:hdr>`,
    ),
    'word/footer1.xml': xml(
      `<w:ftr ${ns}>${para(run('Strona ') + field('PAGE') + run(' z ') + field('NUMPAGES'), '<w:jc w:val="center"/>')}</w:ftr>`,
    ),
    'word/media/chart.png': picture(),
  };
  return Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(files).map(([name, data]) => [name, new Uint8Array(Buffer.from(data))]),
      ),
    ),
  );
}

export const webFile = `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><title>Oferta</title><style>
  body { margin: 0; font: 16px/1.55 system-ui, sans-serif; color: #1d2433; background: #f4f6fb; }
  header { padding: 56px 64px; color: white; background: linear-gradient(135deg, #3b2f80, #0f7b8c); }
  header h1 { margin: 0 0 8px; font-size: 42px; }
  main { padding: 32px 64px; }
  .cards { display: flex; gap: 20px; }
  .card { flex: 1; padding: 20px; background: white; border: 1px solid #d5dae8; border-radius: 14px; }
  .card h2 { margin: 0 0 6px; font-size: 20px; color: #3b2f80; }
  ul li::marker { color: #0f7b8c; }
  table { width: 100%; border-collapse: collapse; margin-top: 20px; background: white; }
  th, td { padding: 10px 14px; border: 1px solid #c9cfe0; text-align: left; }
  th { background: #e6e9f5; }
  .badge::before { content: "Nowość: "; font-weight: bold; }
  a { color: #0f5fbf; }
</style></head><body>
<header><h1>Oferta na źródła światła</h1><p>Zażółć gęślą jaźń, czyli wszystko po polsku.</p></header>
<main>
  <div class="cards">
    <div class="card"><h2>Mała</h2><p>Dla jednej osoby. <strong>Gratis</strong> przez miesiąc.</p></div>
    <div class="card"><h2>Średnia</h2><p>Dla <em>zespołu</em> do dziesięciu osób.</p></div>
    <div class="card"><h2>Duża</h2><p class="badge">wsparcie przez całą dobę.</p></div>
  </div>
  <h2>Co dostajesz</h2>
  <ul><li>Szybką dostawę</li><li>Gwarancję na <u>dwa lata</u></li></ul>
  <ol><li>Zamów</li><li>Zapłać</li></ol>
  <p><a href="https://example.com/oferta">Pełna oferta</a></p>
  <img alt="Wykres" width="240" height="120" src="data:image/png;base64,${picture().toString('base64')}">
  <table><tr><th>Produkt</th><th>Cena</th></tr>
  ${Array.from({ length: 34 }, (_, at) => `<tr><td>Żarówka numer ${at + 1}</td><td>${at + 10} zł</td></tr>`).join('')}
  </table>
</main>
<script>document.body.textContent = 'SCRIPT RAN';</script>
</body></html>
`;
