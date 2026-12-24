import { signedIn } from '../server/http.ts';
import { voiceParts } from '../server/service.ts';
import { voice } from '../server/voice.ts';

export const POST = signedIn((user, body) => voice(voiceParts(), user, body));
