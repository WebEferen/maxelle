import type { RoadmapColumn } from './roadmap.ts';

export const mediaFiles = [
  'background.mp4',
  'background-poster.jpg',
  'trailer.mp4',
  'trailer-poster.jpg',
  'trailer.vtt',
] as const;

// Node runs this file unbuilt, so it cannot import escapeText from the design system.
const e = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const poster = (media: ReadonlySet<string>, name: string) =>
  media.has(name) ? ` poster="./media/${name}"` : '';

// Without a video file the poster still shows as a still image; with neither, CSS draws the scene.
function background(media: ReadonlySet<string>): string {
  if (media.has('background.mp4'))
    return (
      `<video class="film-video" id="film-video" muted loop playsinline preload="metadata" aria-hidden="true" tabindex="-1"${poster(media, 'background-poster.jpg')}>` +
      '<source src="./media/background.mp4" type="video/mp4"></video>'
    );
  if (media.has('background-poster.jpg'))
    return '<img class="film-video" src="./media/background-poster.jpg" alt="">';
  return '<div class="film-still" aria-hidden="true"><img src="./assets/mira.svg" alt=""></div>';
}

function controls(media: ReadonlySet<string>): string {
  const trailer = media.has('trailer.mp4')
    ? '<button class="jx-button jx-button--primary pill" type="button" id="trailer-open" aria-haspopup="dialog" hidden>Watch the film</button>'
    : '';
  const pause = media.has('background.mp4')
    ? '<button class="jx-button jx-button--secondary pill" type="button" id="film-toggle" hidden>Play background</button>'
    : '';
  return trailer + pause;
}

function dialog(media: ReadonlySet<string>): string {
  if (!media.has('trailer.mp4')) return '';
  return (
    '<dialog class="trailer" id="trailer" aria-label="Maxelle trailer">' +
    '<form method="dialog"><button class="jx-button jx-button--secondary pill" type="submit">Close</button></form>' +
    `<video id="trailer-video" controls playsinline preload="none"${poster(media, 'trailer-poster.jpg')}>` +
    '<source src="./media/trailer.mp4" type="video/mp4">' +
    (media.has('trailer.vtt')
      ? '<track kind="captions" src="./media/trailer.vtt" srclang="en" label="English">'
      : '') +
    '</video><p class="trailer-note">Staged scenes. App screens show sample data.</p></dialog>'
  );
}

function columns(roadmap: RoadmapColumn[]): string {
  return roadmap
    .map(
      (column) =>
        `<div class="ledger-column"><h3>${e(column.title)}</h3><p>${e(column.note)}</p><ul>` +
        column.items.map((item) => `<li>${e(item)}</li>`).join('') +
        '</ul></div>',
    )
    .join('');
}

export function renderLanding(
  template: string,
  media: ReadonlySet<string>,
  roadmap: RoadmapColumn[],
): string {
  const slots: Record<string, string> = {
    'film-background': background(media),
    'film-controls': controls(media),
    'trailer-dialog': dialog(media),
    roadmap: columns(roadmap),
  };
  return template.replace(/<!-- slot:([a-z-]+) -->/g, (_, name: string) => {
    const html = slots[name];
    if (html === undefined) throw new Error('Unknown slot: ' + name);
    return html;
  });
}
