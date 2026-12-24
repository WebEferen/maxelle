import { Asset } from 'expo-asset';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { WebView } from 'react-native-webview';
import type { FromEditor, ToEditor } from '../logic/editor-bridge';
import { Notice } from './controls';
import { Shimmer } from './shimmer';

export interface EditorHandle {
  send(message: ToEditor): void;
}
export interface EditorProps {
  title: string;
  onMessage(message: FromEditor): void;
  ref?: Ref<EditorHandle>;
}

/**
 * The editor page from inside the app. It runs its own scripts and nothing else: its policy loads
 * nothing, it cannot be sent anywhere and it opens nothing.
 */
export function EditorView({ title, onMessage, ref }: EditorProps) {
  const view = useRef<WebView<object>>(null);
  const [page, setPage] = useState<string>();
  const [error, setError] = useState('');
  useEffect(() => {
    Asset.fromModule(require('../../assets/editor/editor.html'))
      .downloadAsync()
      .then((asset) => setPage(asset.localUri ?? asset.uri))
      .catch(() => setError('The editor could not be opened.'));
  }, []);
  useImperativeHandle(ref, () => ({
    send: (message) => view.current?.postMessage(JSON.stringify(message)),
  }));
  if (!page) return error ? <Notice text={error} /> : <Shimmer label="Opening the editor" />;
  return (
    <WebView
      ref={view}
      testID="editor"
      accessibilityLabel={title}
      source={{ uri: page }}
      style={{ flex: 1, backgroundColor: '#111111' }}
      // Every address is asked about below. One left off this list would open in the browser.
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={({ url }) =>
        url === page || url === 'about:blank' || url === 'about:srcdoc'
      }
      onMessage={({ nativeEvent }) => onMessage(JSON.parse(nativeEvent.data) as FromEditor)}
      allowFileAccess
      allowingReadAccessToURL={page}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      setSupportMultipleWindows={false}
      incognito
      cacheEnabled={false}
      domStorageEnabled={false}
      allowsLinkPreview={false}
      // A list, because Android ends the app over a plain word here.
      dataDetectorTypes={['none']}
      keyboardDisplayRequiresUserAction={false}
      // The page lays itself out, so only its own parts scroll.
      scrollEnabled={false}
      overScrollMode="never"
      // The system may end the page to free memory. It starts again and is given the file anew.
      onContentProcessDidTerminate={() => view.current?.reload()}
      onRenderProcessGone={() => view.current?.reload()}
    />
  );
}
