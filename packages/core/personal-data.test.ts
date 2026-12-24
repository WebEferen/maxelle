import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addSelection,
  findByRules,
  findHits,
  findPersonalData,
  hiddenEntries,
  restorer,
  hideSwaps,
  restoreSwaps,
  validCard,
  validIban,
  validIdCard,
  validNip,
  validPassport,
  validPesel,
  validRegon,
  valuePattern,
  withModel,
  type TextUnit,
} from './personal-data.js';

// Every number here is made up or a published example.
const found = async (text: string, label = '') =>
  (await findByRules({ text, label })).map(({ kind, start, end }) => [
    kind,
    text.slice(start, end),
  ]);
const hidden = async (texts: string[]) => {
  const units = texts.map((text) => ({ text }));
  const candidates = await findPersonalData(units);
  const swaps = hideSwaps(candidates);
  return {
    candidates,
    texts: texts.map((text) =>
      findHits(text, swaps)
        .reverse()
        .reduce((value, { start, end, to }) => value.slice(0, start) + to + value.slice(end), text),
    ),
  };
};

test('checksums accept good numbers and refuse a changed digit', () => {
  const cases: [(value: string) => boolean, string, string][] = [
    [validPesel, '44051401359', '44051401358'],
    [validPesel, '02070803628', '02070803629'],
    [validNip, '1234563218', '1234563217'],
    [validRegon, '123456785', '123456786'],
    [validRegon, '12345678512347', '12345678512348'],
    [validIban, 'PL61109010140000071219812874', 'PL61109010140000071219812875'],
    [validIban, 'DE89370400440532013000', 'DE89370400440532013001'],
    [validIban, 'GB82WEST12345698765432', 'GB82WEST12345698765433'],
    [validIdCard, 'ABA300000', 'ABA400000'],
    [validPassport, 'ZZ0000000', 'ZZ1000000'],
    [validCard, '4111111111111111', '4111111111111112'],
    [validCard, '378282246310005', '378282246310006'],
  ];
  for (const [valid, good, bad] of cases) {
    assert.equal(valid(good), true, good);
    assert.equal(valid(bad), false, bad);
  }
  // A day that does not exist, with the right last digit.
  assert.equal(validPesel('44023001355'), false);
});

test('each kind is found, also written with spaces or dashes', async () => {
  const cases: [string, string, string][] = [
    ['PESEL: 44051401359.', 'pesel', '44051401359'],
    ['Seller NIP 1234563218', 'nip', '1234563218'],
    ['Seller 123-456-32-18', 'nip', '123-456-32-18'],
    ['PL 1234563218', 'nip', 'PL 1234563218'],
    ['REGON 123456785', 'regon', '123456785'],
    ['REGON: 12345678512347', 'regon', '12345678512347'],
    [
      'Pay to PL61 1090 1014 0000 0712 1981 2874 TODAY',
      'iban',
      'PL61 1090 1014 0000 0712 1981 2874',
    ],
    ['Konto 61 1090 1014 0000 0712 1981 2874.', 'iban', '61 1090 1014 0000 0712 1981 2874'],
    ['DE89370400440532013000', 'iban', 'DE89370400440532013000'],
    ['ID card ABA 300000', 'id-card', 'ABA 300000'],
    ['Passport ZZ0000000', 'passport', 'ZZ0000000'],
    ['Card 4111 1111 1111 1111 exp', 'card', '4111 1111 1111 1111'],
    ['Write to jan.example+a@mail.example.com.', 'email', 'jan.example+a@mail.example.com'],
    ['Call +48 600 100 200.', 'phone', '+48 600 100 200'],
    ['Call 0048600100200', 'phone', '0048600100200'],
    ['Call +44 20 7946 0958', 'phone', '+44 20 7946 0958'],
    ['Kontakt: 600-100-200', 'phone', '600-100-200'],
    ['Biuro (22) 123 45 67', 'phone', '(22) 123 45 67'],
    ['tel. 123456789', 'phone', '123456789'],
    ['Adres: 00-001 Warszawa, Polska', 'postcode', '00-001 Warszawa'],
    ['43-300 Bielsko-Biała', 'postcode', '43-300 Bielsko-Biała'],
    ['65-001 Zielona Góra', 'postcode', '65-001 Zielona Góra'],
    ['Date of birth: 14.05.1944', 'birth-date', '14.05.1944'],
    ['ur. 1944-05-14 w Krakowie', 'birth-date', '1944-05-14'],
    ['Data urodzenia: 14 maja 1944 r.', 'birth-date', '14 maja 1944'],
  ];
  for (const [text, kind, value] of cases)
    assert.deepEqual(await found(text), [[kind, value]], text);
  assert.deepEqual(await found('123456785', 'REGON'), [['regon', '123456785']]);
  assert.deepEqual(await found('600100200', 'Telefon'), [['phone', '600100200']]);
  assert.deepEqual(await found('14.05.1944', 'Data urodzenia'), [['birth-date', '14.05.1944']]);
});

test('amounts, invoice numbers, dates and look-alikes are left alone', async () => {
  for (const text of [
    'Total 1 234 567,89 zł',
    'Total 600 100 200 zł',
    'Total 600 100 200,50',
    'PLN 512 345 678',
    'Budget 250 000 000 and 123456785 units',
    'Amount 600100200',
    'Invoice 2024/05/001234',
    'Invoice FV-1234563218-7',
    'Invoice no. 1234563218',
    'Meeting on 14.05.2026 at 10:00',
    'Born in Warsaw. The contract of 14.05.2026 says more than forty letters before it.',
    'Order 44051401358',
    'Ref 4111111111111112',
    'ISBN 9788375780635',
    'PL61 1090 1014 0000 0712 1981 2875',
    'ABA 400000 and ZZ1000000',
    'Pages 10-200, section 12-345 of the act',
    'IP 192.168.100.200',
    'Version 1.2.3 of 2026',
    'x@y and user@host',
    'Sum: 12 345 678 901',
  ])
    assert.deepEqual(await found(text), [], text);
});

test('one value gets one replacement, however it is written, and comes back', async () => {
  const { candidates, texts } = await hidden([
    'Call +48 600 100 200 or write to Jan.Example@example.com.',
    'Again 600100200, again jan.example@example.com, PESEL 44051401359.',
    'Other PESEL 02070803628 and PESEL 440514 01359.',
  ]);
  assert.deepEqual(
    candidates.map(({ replacement }) => replacement),
    ['Phone 1', 'E-mail 1', 'PESEL 1', 'PESEL 2'],
  );
  assert.deepEqual(texts, [
    'Call Phone 1 or write to E-mail 1.',
    'Again Phone 1, again E-mail 1, PESEL PESEL 1.',
    'Other PESEL PESEL 2 and PESEL PESEL 1.',
  ]);
  const table = candidates.map(({ replacement, value }) => ({ replacement, value }));
  assert.equal(
    findHits('PESEL 1, PESEL 10 and PESEL 2', restoreSwaps(table))
      .map(({ to }) => to)
      .join(),
    '44051401359,02070803628',
  );
});

test('a selection is hidden in every place, as whole words only', async () => {
  const units: TextUnit[] = [
    { text: 'Jan Testowy signs. JAN  TESTOWY pays. Testowy agrees, Testowym is another form.' },
    { text: 'Hidden 1 is already a word here.' },
  ];
  const added = addSelection([], 'Testowy', units)!;
  assert.deepEqual(added.added, [0]);
  assert.equal(added.candidates[0]!.replacement, 'Hidden 2');
  const hits = findHits(units[0]!.text, hideSwaps(added.candidates));
  assert.equal(hits.length, 3);
  assert.equal(addSelection([], 'estow', units), undefined);
  assert.equal(addSelection([], 'x', units), undefined);
  // The same words again only switch the value back on.
  const again = addSelection([{ ...added.candidates[0]!, hidden: false }], ' testowy ', units)!;
  assert.equal(again.candidates.length, 1);
  assert.equal(again.candidates[0]!.hidden, true);
});

test('a name is found in its other cases, and a word that only begins like it is not', () => {
  const all = (name: string, text: string) => text.match(valuePattern('person', name)) ?? [];
  for (const [name, forms] of [
    ['Jan Kowalski', 'Jan Kowalski; Jana Kowalskiego; Janowi Kowalskiemu; Janem Kowalskim'],
    ['Anna Wiśniewska', 'Anny Wiśniewskiej; Annie Wiśniewskiej; Annę Wiśniewską'],
    ['Marek Nowak', 'Marka Nowaka; Markowi Nowakowi; Markiem Nowakiem'],
    ['Paweł Zając', 'Pawła Zająca; Pawłowi Zającowi'],
    ['Robert Lis', 'Robercie Lisie'],
    ['Monika', 'Monice; Moniki; Monikę'],
    ['Pawła', 'Paweł; Pawłem'],
    ['Kowalskiego', 'Kowalski; Kowalska; KOWALSKIEGO'],
    ['Anna Nowak-Zielińska', 'Anny Nowak-Zielińskiej'],
  ] as const)
    for (const form of forms.split('; ')) assert.deepEqual(all(name, `z ${form} tu`), [form], form);
  assert.deepEqual(all('Ola Kot', 'olej i kotlet, Olaf Kotarski'), []);
  assert.deepEqual(all('Jan Kowalski', 'pan Kowalski i Janina Kowalczyk'), ['Kowalski']);
});

test('the model adds to the rules, and a number with a check digit stays with the rules', async () => {
  const units = [
    { text: 'Jan Kowalski, PESEL 44051401359, ul. Długa 5, 00-238 Warszawa.' },
    { text: 'Umowę z Janem Kowalskim podpisał Orlen w środę.' },
  ];
  const span = (index: number, value: string, label: string) => {
    const start = units[index]!.text.indexOf(value);
    return { start, end: start + value.length, label };
  };
  const found = await findPersonalData(units, [
    withModel(units, [
      [
        span(0, 'Jan Kowalski', 'PERSON_NAME'),
        span(0, '44051401359', 'PHONE_NUMBER'),
        span(0, 'ul. Długa 5, 00-238 Warszawa', 'POSTAL_ADDRESS'),
      ],
      [
        span(1, 'Janem Kowalskim', 'PERSON_NAME'),
        span(1, 'Orlen', 'ORGANIZATION_NAME'),
        span(1, 'środę', 'DATE_TIME'),
      ],
    ]),
  ]);
  assert.deepEqual(
    found.map(({ kind, value, replacement }) => [kind, value, replacement]),
    [
      ['person', 'Jan Kowalski', 'Person 1'],
      ['pesel', '44051401359', 'PESEL 1'],
      ['address', 'ul. Długa 5, 00-238 Warszawa', 'Address 1'],
      ['company', 'Orlen', 'Company 1'],
    ],
  );
  assert.equal(
    findHits(units[1]!.text, hideSwaps(found))
      .reverse()
      .reduce(
        (text, { start, end, to }) => text.slice(0, start) + to + text.slice(end),
        units[1]!.text,
      ),
    'Umowę z Person 1 podpisał Company 1 w środę.',
  );
});

test('every place gets back the form it had, also in a copy that was edited', () => {
  const texts = [
    'Anna Kowalska podpisała umowę.',
    'Spotkanie z Anną Kowalską w środę.',
    'Fakturę dla Anny Kowalskiej wysłano.',
    'Anny Kowalskiej',
  ];
  const candidates = [
    { kind: 'person' as const, value: 'Anna Kowalska', replacement: 'Person 1', hidden: true },
  ];
  const table = hiddenEntries(texts, candidates);
  assert.equal(table[0]!.places!.length, 4);
  const back = (copy: readonly string[]) => {
    const find = restorer(table);
    return copy.map((text) =>
      find(text)
        .reverse()
        .reduce((all, { start, end, to }) => all.slice(0, start) + to + all.slice(end), text),
    );
  };
  const copy = [
    'Person 1 podpisała umowę.',
    'Spotkanie z Person 1 w środę.',
    'Fakturę dla Person 1 wysłano.',
    'Person 1',
  ];
  assert.deepEqual(back(copy), texts);
  assert.deepEqual(back(['Nowy akapit.', copy[2]!, copy[1]!]).slice(1), [texts[2], texts[1]]);
  assert.deepEqual(back(['Spotkanie z Person 1 w czwartek rano.']), [
    'Spotkanie z Anną Kowalską w czwartek rano.',
  ]);
  // Nothing beside it is as it was, so the value as it was first found stands.
  assert.deepEqual(back(['Jutro Person 1!']), ['Jutro Anna Kowalska!']);
  // A table from before places were kept.
  const old = restorer([{ replacement: 'Person 1', value: 'Anna Kowalska' }]);
  assert.equal(old(copy[1]!)[0]!.to, 'Anna Kowalska');
  const same = hiddenEntries(['Jan i Jan'], [{ ...candidates[0]!, value: 'Jan' }]);
  assert.deepEqual(same, [{ replacement: 'Person 1', value: 'Jan' }]);
});
