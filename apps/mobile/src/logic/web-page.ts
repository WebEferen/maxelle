const policy =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">';

/** The policy goes before everything the page says, so nothing in it loads from anywhere. */
export const inert = (html: string): string =>
  policy + html.replace(/<meta[^>]+http-equiv[^>]*>/gi, '');
