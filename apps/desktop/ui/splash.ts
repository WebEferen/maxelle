import { createHomeArt } from './home-art.js';

const gather = 1.2;
const longest = 2600;

/** The pixels gather into Maxelle while the workspace opens. Gives a function that clears the way. */
export function openingSplash(splash: HTMLElement | null): () => void {
  const art = splash?.querySelector<HTMLElement>('.home-art');
  if (!splash || !art) return () => {};
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // The picture itself stays hidden until it is known whether the pixels can be drawn.
  if (!still) createHomeArt((seconds) => Math.max(0, 1 - seconds / gather))(art);
  const seen = new Promise<void>((done) => {
    const began = performance.now();
    const look = () => {
      const late = performance.now() - began > longest;
      if (still || late) return done();
      if (art.hasAttribute('data-live')) return void setTimeout(done, gather * 1000 + 150);
      setTimeout(look, 50);
    };
    look();
  });
  return () =>
    void seen.then(() => {
      splash.setAttribute('data-gone', '');
      setTimeout(() => splash.remove(), still ? 0 : 420);
    });
}
