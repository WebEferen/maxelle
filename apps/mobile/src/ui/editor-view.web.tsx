import { Asset } from 'expo-asset';
import { useEffect, useImperativeHandle, useRef } from 'react';
import type { FromEditor } from '../logic/editor-bridge';
import type { EditorProps } from './editor-view';

const page = () => Asset.fromModule(require('../../assets/editor/editor.html')).uri;

/** The browser preview: the same page in a frame that shares nothing with the app. */
export function EditorView({ title, onMessage, ref }: EditorProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const heard = useRef(onMessage);
  heard.current = onMessage;
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source === frame.current?.contentWindow && typeof event.data === 'string')
        heard.current(JSON.parse(event.data) as FromEditor);
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, []);
  useImperativeHandle(ref, () => ({
    // The frame has no origin of its own, so no narrower target can be named.
    send: (message) => frame.current?.contentWindow?.postMessage(JSON.stringify(message), '*'),
  }));
  return (
    <iframe
      ref={frame}
      sandbox="allow-scripts"
      title={title}
      src={page()}
      style={{ flex: 1, width: '100%', border: 0 }}
    />
  );
}
