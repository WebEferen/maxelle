/** What a click would do, judged by the words on it. Errs on the side of asking. */
const lasting = [
  // English
  'buy|purchase|order|checkout|pay|donate|subscribe|book|reserve|bid',
  'send|submit|publish|post|tweet|reply|share|invite|transfer|withdraw',
  'delete|remove|erase|discard|unsubscribe|deactivate|cancel (?:my|the|your|order|subscription|plan|account)',
  'accept|agree|allow|authori[sz]e|grant|sign up|register|create account|place|confirm|install|uninstall',
  // Polish
  'kup|kupuj[eę]?|kupi[eęcć]|zam[oó]w\\w*|zap[lł]a[cć]\\w*|p[lł]ac[eęi]\\w*|rezerwuj|zarezerwuj|wp[lł]a[cć]\\w*',
  'wy[sś]lij|opublikuj|udost[eę]pnij|odpowiedz|przelej|zapro[sś]',
  'usu[nń]\\w*|skasuj|anuluj (?:zam|sub|kont)\\w*|dezaktywuj',
  'akceptuj\\w*|zaakceptuj|zgadzam|zezw[oó]l|autoryzuj|zarejestruj|za[lł][oó][zż] konto|potwierd[zź]\\w*|zainstaluj|odinstaluj',
  // German, Spanish, French
  'kaufen|bestellen|bezahlen|senden|absenden|l[oö]schen|zustimmen|best[aä]tigen|buchen',
  'comprar|pagar|enviar|eliminar|borrar|aceptar|confirmar|reservar',
  'acheter|payer|envoyer|supprimer|accepter|confirmer|r[eé]server',
].join('|');
const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${lasting})(?![\\p{L}\\p{N}])`, 'iu');

export const looksLasting = (name: string): boolean => pattern.test(name);

export interface Step {
  role: string;
  name: string;
  submits: boolean;
  method: string;
  fields: number;
}

/** Whether a click, or Enter, does something that stays: a buy, a send, a delete. */
export const lastingStep = (place: Step, enter = false): boolean =>
  ((place.submits || enter) && place.method === 'post' && place.fields > 1) ||
  (looksLasting(place.name) && !(enter && place.role === 'textbox'));

/** Fields only the person fills in. */
export const isSecretField = (role: string, name: string, hint = ''): boolean =>
  role === 'password' ||
  /\bcc-|one-time-code|(?:new|current)-password/.test(hint) ||
  /password|passcode|has[lł]o|\bpin\b|cvv|cvc|security code|card number|numer karty|kod (?:sms|blik)|\bblik\b|one[- ]time code|\biban\b|\bpesel\b|social security/iu.test(
    name,
  );
