import { connect, constants, type ClientHttp2Session } from 'node:http2';
import { importPKCS8, SignJWT } from 'jose';

export interface ApnsMessage {
  token: string;
  sandbox: boolean;
  priority: 5 | 10;
  payload: object;
}
/** Answers with the tokens that no longer exist. */
export type SendActivities = (messages: ApnsMessage[]) => Promise<string[]>;

const topic = 'ai.maxelle.app.push-type.liveactivity';
const hosts = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
};
/** Apple refuses a token older than an hour, and one renewed more often than every 20 minutes. */
const jwtLifeMs = 40 * 60_000;

/** Nothing without all three, and then nothing is sent. */
export function apnsFrom(
  env: Record<string, string | undefined> = process.env,
  { origins = hosts, now = Date.now } = {},
): SendActivities | undefined {
  const { APNS_KEY: pem, APNS_KEY_ID: keyId, APNS_TEAM_ID: teamId } = env;
  if (!pem || !keyId || !teamId) return undefined;
  let held: { jwt: Promise<string>; at: number } | undefined;
  const jwt = () => {
    const time = now();
    if (!held || time - held.at >= jwtLifeMs)
      held = {
        at: time,
        jwt: importPKCS8(pem.replaceAll('\\n', '\n'), 'ES256').then((key) =>
          new SignJWT()
            .setProtectedHeader({ alg: 'ES256', kid: keyId })
            .setIssuer(teamId)
            .setIssuedAt(Math.floor(time / 1000))
            .sign(key),
        ),
      };
    return held.jwt;
  };

  const post = (session: ClientHttp2Session, authorization: string, message: ApnsMessage) =>
    new Promise<boolean>((resolve) => {
      const stream = session.request({
        [constants.HTTP2_HEADER_METHOD]: 'POST',
        [constants.HTTP2_HEADER_PATH]: '/3/device/' + message.token,
        authorization,
        'apns-topic': topic,
        'apns-push-type': 'liveactivity',
        'apns-priority': String(message.priority),
      });
      let status = 0;
      let text = '';
      stream.setTimeout(10_000, () => stream.close());
      stream.on('response', (headers) => (status = Number(headers[':status'])));
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => (text += chunk));
      stream.on('error', () => {});
      stream.on('close', () => {
        const gone = status === 410 || (status === 400 && text.includes('BadDeviceToken'));
        // Neither the token nor the JWT goes into a log.
        if (status !== 200 && !gone) console.error('Apple answered ' + status);
        resolve(gone);
      });
      stream.end(JSON.stringify(message.payload));
    });

  return async (messages) => {
    const authorization = 'bearer ' + (await jwt());
    const gone: string[] = [];
    await Promise.all(
      [false, true].map(async (sandbox) => {
        const some = messages.filter((message) => message.sandbox === sandbox);
        if (!some.length) return;
        const session = connect(sandbox ? origins.sandbox : origins.production);
        session.on('error', () => console.error('Apple could not be reached.'));
        try {
          await Promise.all(
            some.map(async (message) => {
              if (await post(session, authorization, message)) gone.push(message.token);
            }),
          );
        } finally {
          session.close();
        }
      }),
    );
    return gone;
  };
}
