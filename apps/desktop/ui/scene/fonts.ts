// The faces of presentations and canvases. They ship with the app and have metric twins in Office.
import { fonts, roughMeasure, type FontName, type Measure } from '@maxelle/core';

export const variants = [
  { bold: false, italic: false, name: 'Regular' },
  { bold: true, italic: false, name: 'Bold' },
  { bold: false, italic: true, name: 'Italic' },
  { bold: true, italic: true, name: 'BoldItalic' },
] as const;

export const fontFile = (font: FontName, variant: string): string =>
  `./assets/${fonts[font].files}-${variant}.${fonts[font].ending}`;

let loading: Promise<void> | undefined;
let loaded = false;
let pen: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();

export function loadSceneFonts(): Promise<void> {
  return (loading ??= Promise.all(
    (Object.keys(fonts) as FontName[]).flatMap((font) =>
      variants.map(async ({ bold, italic, name }) => {
        const url = new URL(fontFile(font, name), document.baseURI).href;
        const face = new FontFace(fonts[font].family, `url("${url}")`, {
          weight: bold ? 'bold' : 'normal',
          style: italic ? 'italic' : 'normal',
        });
        document.fonts.add(face);
        // A face that will not load leaves its twin from the system.
        await face.load().catch(() => {});
      }),
    ),
  ).then(() => {
    loaded = true;
  }));
}

export const fontString = (font: FontName, size: number, bold: boolean, italic: boolean) =>
  `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px '${fonts[font].family}', '${fonts[font].office}', ${fonts[font].fallback}`;

export const measureText: Measure = (text, font, size, bold, italic) => {
  // Before the faces are in, a guess on the wide side beats the width of another font.
  if (!loaded) return roughMeasure(text, font, size, bold, italic);
  // Measured once at one size, so a growing or shrinking text asks the font only once.
  const key = `${font}${+bold}${+italic}${text}`;
  let width = widths.get(key);
  if (width === undefined) {
    pen ??= document.createElement('canvas').getContext('2d');
    if (!pen) return roughMeasure(text, font, size, bold, italic);
    pen.font = fontString(font, 100, bold, italic);
    width = pen.measureText(text).width / 100;
    if (widths.size > 20_000) widths.clear();
    widths.set(key, width);
  }
  return width * size;
};

export const dataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
