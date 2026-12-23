import { publicReleases, type Release } from '../releases.ts';
import { renderChangelog, renderDownload, visits } from '../render.ts';

/** The page is built rarely and releases come weekly, so what depends on them is asked for here. */
export async function answer(url: string, load: () => Promise<Release[]>): Promise<Response> {
  const changelog = new URL(url).searchParams.get('view') === 'changelog';
  let releases: Release[];
  try {
    releases = await load();
  } catch {
    return new Response('The releases could not be read. Try again.', {
      status: 502,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  if (!releases.length)
    return changelog
      ? new Response(null, { status: 307, headers: { Location: '/#download' } })
      : new Response(null, { status: 204 });
  const html = changelog
    ? renderChangelog(releases).replace('</head>', visits + '</head>')
    : renderDownload(releases[0]);
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=0, s-maxage=600, stale-while-revalidate=604800',
    },
  });
}

export const GET = (request: Request): Promise<Response> => answer(request.url, publicReleases);
