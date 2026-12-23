import { computer } from '../server/computer.ts';
import { signedIn } from '../server/http.ts';
import { requireComputer } from '../server/service.ts';

export const POST = signedIn((user, body) => computer(requireComputer(), user, body));
