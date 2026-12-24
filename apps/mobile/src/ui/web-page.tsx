import { WebView } from 'react-native-webview';
import { inert } from '../logic/web-page';

/** A web page of a document: its looks, never its scripts, and it loads and opens nothing. */
export function WebPage({ html, title }: { html: string; title: string }) {
  return (
    <WebView
      testID="web-page"
      accessibilityLabel={title}
      source={{ html: inert(html) }}
      style={{ height: 520, borderRadius: 12, backgroundColor: '#ffffff' }}
      javaScriptEnabled={false}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={(request) => request.url === 'about:blank'}
      allowsLinkPreview={false}
      dataDetectorTypes={['none']}
    />
  );
}
