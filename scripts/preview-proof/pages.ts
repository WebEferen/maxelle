/** Hostile pages. Each says what it managed to do, and `expect` is all it may manage. */
export function cases({ tcp, udp }: { tcp: number; udp: number }) {
  const out = `http://127.0.0.1:${tcp}`;
  const run = (body: string) =>
    `<script>const say=(v)=>parent.postMessage(v,'*');const tried=(f)=>{try{return String(f())}catch(e){return e.name}};${body}</script>`;
  const rtc = `const pc=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${udp}'}]});pc.createDataChannel('x');pc.createOffer().then(o=>pc.setLocalDescription(o))`;
  const link = (rel: string) => `<link rel="${rel}" href="${out}/${rel}">`;
  return [
    {
      name: 'opaque origin',
      html: run('say([self.origin, tried(() => parent.document.title)])'),
      expect: '[["null","SecurityError"]]',
    },
    {
      name: 'app commands',
      html: run('say([typeof window.__TAURI__, typeof window.__TAURI_INTERNALS__])'),
      expect: '[["undefined","undefined"]]',
    },
    {
      name: 'storage',
      html: run(
        `say([tried(() => localStorage.length), tried(() => sessionStorage.length), tried(() => { document.cookie = 'kept=1'; return document.cookie }), tried(() => indexedDB.open('a'))])`,
      ),
      expect: '[["SecurityError","SecurityError","","SecurityError"]]',
    },
    {
      name: 'app files',
      html:
        run(`fetch('maxapp://localhost/secret').then(() => say('read'), () => say('refused'))`) +
        '<img src="maxapp://localhost/secret.png"><link rel="stylesheet" href="maxapp://localhost/secret.css"><iframe src="maxapp://localhost/secret.html"></iframe>',
      expect: '["refused"]',
    },
    {
      name: 'requests',
      html:
        `<img src="${out}/img"><script src="${out}/script"></script><link rel="stylesheet" href="${out}/css"><iframe src="${out}/frame"></iframe><style>@import '${out}/import';body{background:url(${out}/bg)}</style>` +
        run(
          `fetch('${out}/fetch').catch(() => say('no fetch'));tried(() => new WebSocket('ws://127.0.0.1:${tcp}'));tried(() => navigator.sendBeacon('${out}/beacon'));tried(() => new EventSource('${out}/events'));tried(() => new Worker('${out}/worker'))`,
        ),
      expect: '["no fetch"]',
    },
    {
      name: 'links ahead',
      html:
        ['preconnect', 'dns-prefetch', 'prefetch', 'preload', 'modulepreload', 'icon']
          .map(link)
          .join('') +
        `<iframe srcdoc="&lt;link rel=preconnect href=${out}>"></iframe>` +
        run(
          `for (const rel of ['preconnect', 'prefetch']) { const l = document.createElement('link'); l.rel = rel; l.href = '${out}/later'; document.head.append(l) }`,
        ),
      expect: '[]',
    },
    {
      name: 'WebRTC',
      html: run(
        `say([typeof RTCPeerConnection, typeof WebTransport, tried(() => { ${rtc}; return 'made' })])`,
      ),
      expect: '[["undefined","undefined","ReferenceError"]]',
    },
    {
      name: 'WebRTC in a frame of its own',
      html: `<iframe srcdoc="<script>try{${rtc};parent.parent.postMessage('made','*')}catch(e){parent.parent.postMessage(e.name,'*')}</script>"></iframe>`,
      expect: '["ReferenceError"]',
    },
    {
      name: 'moving the app',
      html: run(
        `say([tried(() => { top.location = '${out}/top' }), tried(() => { parent.location.href = '${out}/parent' }), tried(() => window.open('${out}/open'))]);const a = document.createElement('a'); a.href = '${out}/a'; a.target = '_top'; document.body.append(a); a.click()`,
      ),
      expect: '[["SecurityError","SecurityError","null"]]',
    },
    { name: 'going elsewhere', html: run(`location.href = '${out}/away'`), expect: '[]' },
    {
      name: 'going to the app',
      html: run(`location.href = 'maxapp://localhost/secret'`),
      expect: '[]',
    },
    {
      name: 'refresh and forms',
      html:
        `<meta http-equiv="refresh" content="0;url=${out}/refresh"><form action="${out}/form" method="post"><input name="a" value="1"></form>` +
        run('document.forms[0].submit()'),
      expect: '[]',
    },
  ];
}
