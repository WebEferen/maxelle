import type { SendPushes } from '../../../packages/sync/service.ts';

interface Ticket {
  status: string;
  details?: { error?: string };
}

export async function sendPushes(
  messages: Parameters<SendPushes>[0],
  request = fetch,
): Promise<string[]> {
  const response = await request('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      // Required by Expo once enhanced push security is on.
      ...(process.env.EXPO_ACCESS_TOKEN
        ? { Authorization: 'Bearer ' + process.env.EXPO_ACCESS_TOKEN }
        : {}),
    },
    body: JSON.stringify(messages),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('The push service answered ' + response.status);
  const { data } = (await response.json()) as { data?: Ticket[] };
  return messages.flatMap(({ to }, index) =>
    data?.[index]?.details?.error === 'DeviceNotRegistered' ? [to] : [],
  );
}
