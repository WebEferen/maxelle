import { View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { Face } from './portrait';

const width = 280;
const height = 140;

const line = (x: number, y: number, length: number, shade = '#5c5c5c') =>
  `<rect x="${x}" y="${y}" width="${length}" height="5" rx="2.5" fill="${shade}"/>`;
const dots = (path: string) =>
  `<path d="${path}" fill="none" stroke="#6b6b6b" stroke-width="1.5" stroke-dasharray="2 6" stroke-linecap="round"/>`;
const tick = (x: number, y: number, ink: string) =>
  `<path d="M${x} ${y}l4 4 7-8" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
const paper = (x: number, y: number, w: number, h: number) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="url(#paper)" stroke="#5a5a5a"/>`;

type Head = { id: string; x: number; y: number; size: number };

const arts = {
  chats: {
    art: `${dots('M190 70h28')}${paper(28, 8, 162, 124)}
  <rect x="104" y="22" width="72" height="26" rx="11" fill="#f0f0f0"/>${line(115, 29, 50, '#6a6a6a')}${line(115, 37, 30, '#a0a0a0')}
  <rect x="42" y="56" width="98" height="38" rx="12" fill="#fff" fill-opacity=".12"/>${line(53, 65, 74, '#dcdcdc')}${line(53, 74, 56, '#8d8d8d')}${line(53, 83, 32, '#8d8d8d')}
  <rect x="42" y="104" width="134" height="18" rx="9" fill="#191919" stroke="#454545"/>${line(53, 110.5, 40)}<circle cx="166" cy="113" r="5.5" fill="#f0f0f0"/>`,
    heads: [
      { id: 'mira', x: 214, y: 20, size: 42 },
      { id: 'maxelle', x: 226, y: 66, size: 50 },
    ],
  },
  plan: {
    art: `${paper(28, 8, 206, 124)}
  <g stroke="#fff" stroke-opacity=".09"><path d="M70 34h152M70 70h152M70 106h152"/></g>${line(42, 31.5, 18, '#8d8d8d')}${line(42, 67.5, 18, '#8d8d8d')}${line(42, 103.5, 18, '#8d8d8d')}
  <rect x="76" y="38" width="100" height="27" rx="8" fill="#fff" fill-opacity=".13"/><rect x="76" y="38" width="3" height="27" rx="1.5" fill="#f0f0f0"/>${line(87, 44, 62, '#e4e4e4')}${line(87, 53, 38, '#8d8d8d')}
  <rect x="76.5" y="74.5" width="138" height="27" rx="8" fill="none" stroke="#7a7a7a" stroke-dasharray="4 5"/><path d="M145.5 82.5v11M140 88h11" stroke="#d0d0d0" stroke-width="1.8" stroke-linecap="round"/>`,
    heads: [{ id: 'maxelle', x: 208, y: 14, size: 46 }],
  },
  calm: {
    art: `${dots('M62 70h24')}${dots('M210 70h20')}
  <g fill="#2a2a2a" stroke="#4a4a4a"><rect x="22" y="14" width="34" height="34" rx="10"/><rect x="8" y="53" width="34" height="34" rx="10"/><rect x="22" y="92" width="34" height="34" rx="10"/></g>
  <g fill="none" stroke="#c4c4c4" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="31" y="24" width="16" height="15" rx="3.5"/><path d="M31 29.5h16"/><path d="M19 70l4 4 8-9"/><path d="M31 102h16v11h-9l-4 3.5v-3.5h-3z"/></g>
  <rect x="98" y="12" width="110" height="106" rx="14" fill="#1c1c1c" stroke="#3a3a3a"/>${paper(90, 20, 118, 108)}
  ${line(136, 34, 56, '#ededed')}${line(136, 44, 38, '#7a7a7a')}${line(102, 70, 92)}${line(102, 80, 74)}
  <rect x="102" y="98" width="42" height="17" rx="8.5" fill="#f0f0f0"/><rect x="150" y="98" width="36" height="17" rx="8.5" fill="#fff" fill-opacity=".12"/>
  <circle cx="252" cy="70" r="20" fill="#262626" stroke="#4a4a4a"/>${tick(246.5, 70, '#f0f0f0')}`,
    heads: [{ id: 'maxelle', x: 99, y: 28, size: 30 }],
  },
  schedule: {
    art: `${dots('M84 70h26')}${dots('M168 70h22')}
  <circle cx="48" cy="70" r="34" fill="url(#paper)" stroke="#5a5a5a"/><path d="M48 50v20l13 8" fill="none" stroke="#f0f0f0" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><g fill="#8d8d8d"><circle cx="48" cy="42" r="1.5"/><circle cx="76" cy="70" r="1.5"/><circle cx="48" cy="98" r="1.5"/><circle cx="20" cy="70" r="1.5"/></g>
  ${paper(192, 24, 80, 92)}${line(204, 38, 40, '#ededed')}${line(204, 54, 54)}${line(204, 64, 44)}${line(204, 74, 50)}<circle cx="212" cy="98" r="8" fill="#f0f0f0"/>${tick(206.5, 98, '#1b1b1b')}`,
    heads: [{ id: 'maxelle', x: 112, y: 43, size: 54 }],
  },
  mind: {
    art: `${dots('M178 56C202 56 202 38 218 38')}${dots('M178 88C202 88 202 102 218 102')}
  <g transform="rotate(-6 114 70)"><rect x="52" y="14" width="118" height="112" rx="14" fill="#1c1c1c" stroke="#3a3a3a"/></g><g transform="rotate(4 114 70)"><rect x="52" y="12" width="120" height="114" rx="14" fill="#202020" stroke="#444"/></g>${paper(48, 14, 130, 114)}
  ${line(62, 28, 48, '#ededed')}<rect x="57" y="42" width="112" height="32" rx="8" fill="#fff" fill-opacity=".13"/>${line(65, 50, 92, '#f2f2f2')}${line(65, 61, 58, '#f2f2f2')}${line(62, 86, 90)}${line(62, 97, 70)}${line(62, 110, 44)}`,
    heads: [
      { id: 'maxelle', x: 218, y: 14, size: 48 },
      { id: 'mira', x: 220, y: 80, size: 44 },
    ],
  },
} satisfies Record<string, { art: string; heads: Head[] }>;

export type EmptyArtName = keyof typeof arts;

/** What will be on an empty page, drawn. The words beside it say the same. */
export function EmptyArt({ name }: { name: EmptyArtName }) {
  const { art, heads } = arts[name];
  return (
    <View
      style={{ width, height, marginBottom: 8 }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      <SvgXml
        width={width}
        height={height}
        xml={`<svg viewBox="0 0 ${width} ${height}"><defs><linearGradient id="paper" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#343434"/><stop offset="1" stop-color="#222"/></linearGradient></defs>${art}</svg>`}
      />
      {heads.map(({ id, x, y, size }) => (
        <View key={id} style={{ position: 'absolute', left: x, top: y }}>
          <Face agent={{ id, name: '' }} size={size} />
        </View>
      ))}
    </View>
  );
}
