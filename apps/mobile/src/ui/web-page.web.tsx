import { inert } from '../logic/web-page';

/** The browser preview: a frame where nothing runs. */
export function WebPage({ html, title }: { html: string; title: string }) {
  return (
    <iframe
      sandbox=""
      title={title}
      srcDoc={inert(html)}
      style={{ height: 520, width: '100%', border: 0, borderRadius: 12, background: '#ffffff' }}
    />
  );
}
