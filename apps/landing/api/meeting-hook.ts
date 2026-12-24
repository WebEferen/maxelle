import { open } from '../server/http.ts';
import { meetingHook } from '../server/meeting.ts';
import { meetingParts } from '../server/service.ts';

/** The meeting provider posts here, signed with the secret of our workspace. */
export const POST = open(async (_sql, request) =>
  meetingHook(meetingParts(), request.headers, await request.text()),
);
