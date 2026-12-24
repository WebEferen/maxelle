import { signedIn } from '../server/http.ts';
import { meeting } from '../server/meeting.ts';
import { meetingParts } from '../server/service.ts';

export const POST = signedIn((user, body) => meeting(meetingParts(), user, body));
