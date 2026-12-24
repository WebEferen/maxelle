import { openEnvelope } from '../sync/envelope.js';
import { plainName, meetingBot, type BotMeeting } from '../sync/meeting.js';

/** Opens what the service sealed for this computer. What does not open is left out. */
export async function openMeetings(secret: JsonWebKey, answer: unknown) {
  const { meetings } = (answer ?? {}) as { meetings?: BotMeeting[] };
  return {
    meetings: await Promise.all(
      (Array.isArray(meetings) ? meetings : []).map(async ({ about, lines, ...meeting }) => {
        const open = (sealed: string) =>
          openEnvelope(secret, meeting.id, sealed).then(
            (value) => value as Record<string, unknown>,
            () => undefined,
          );
        const title = plainName((about ? await open(about) : undefined)?.title, meetingBot.title);
        const read = lines
          ? await Promise.all(
              lines.map(async ({ seq, sealed }) => {
                const line = await open(sealed);
                return {
                  seq,
                  at: Number(line?.at) || 0,
                  end: Number(line?.end) || 0,
                  side: 'others' as const,
                  speaker: plainName(line?.speaker, meetingBot.speaker) || 'Someone',
                  text: plainName(line?.text, meetingBot.line),
                };
              }),
            )
          : undefined;
        return { ...meeting, ...(title ? { title } : {}), ...(read ? { lines: read } : {}) };
      }),
    ),
  };
}
