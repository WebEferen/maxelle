import { billingStep, settingsFrom } from '../server/billing.ts';
import { endpoint } from '../server/http.ts';

export const POST = endpoint((sql, user, body) => billingStep(settingsFrom(), sql, user, body));
