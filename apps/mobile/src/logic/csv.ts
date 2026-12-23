/** Rows of a CSV file. The separator is a semicolon when the first line has more of those. */
export function parseCsv(text: string, maxRows = Infinity): string[][] {
  const first = text.slice(0, text.indexOf('\n') + 1 || text.length);
  const separator = first.split(';').length > first.split(',').length ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const end = () => {
    row.push(cell);
    cell = '';
    if (row.length > 1 || row[0]) rows.push(row);
    row = [];
  };
  for (let at = text.charCodeAt(0) === 0xfeff ? 1 : 0; at < text.length; at++) {
    const letter = text[at]!;
    if (quoted) {
      if (letter !== '"') cell += letter;
      else if (text[at + 1] === '"') cell += text[++at];
      else quoted = false;
    } else if (letter === '"' && !cell) quoted = true;
    else if (letter === separator) {
      row.push(cell);
      cell = '';
    } else if (letter === '\n') {
      end();
      if (rows.length >= maxRows) return rows;
    } else if (letter !== '\r') cell += letter;
  }
  if (cell || row.length) end();
  return rows;
}
