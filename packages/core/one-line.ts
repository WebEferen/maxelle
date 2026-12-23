/** A message as one line of plain text, for lists, titles and notices. Markdown marks are left out. */
export const oneLine = (text: string): string =>
  text
    .replace(/^\s*(?:```.*|(?:[-*_] *){3,}|\|?[ :|-]*-{3,}[ :|-]*)$/gm, '')
    .replace(/^\s*(?:(?:#{1,6}|>|[-*+](?: \[[ xX]\])?)\s+)+/gm, '')
    .replace(/^\s*\|(.*)\|\s*$/gm, (_, row: string) => row.replace(/\s*\|\s*/g, ', '))
    .replace(/!?\[([^\]\n]*)\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*\)/g, '$1')
    .replace(/(\*\*|__|~~)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])/g, '$1')
    .replace(/(?<!\w)_(?=[^\s_])([^_\n]*[^\s_])_(?!\w)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
