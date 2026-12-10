/**
 * How a road's OSM name is written on a street plate, the HUD and the minimap. One place, so
 * the three always agree (a street is "ul. Krakowska" on the HUD, KRAKOWSKA under a small
 * "ul." on its plate, and "Krakowska" on the minimap).
 */

export interface StreetName {
  /** Small word in front, as on a Polish plate: "ul.", "al.", "os.", or '' (rondo, plac, bare names). */
  prefix: string;
  /** The name itself: "Krakowska", "Rondo im. Michała Caputy". */
  main: string;
  /** As the HUD writes it: "ul. Krakowska", "al. Wolności". */
  full: string;
}

/** Roads that have no name of their own in the data (mapData calls them "Droga lokalna"). */
const PLACEHOLDER_NAMES = new Set(['', 'Droga lokalna', 'Droga wokół jeziora', 'Parking']);

/** "DW 948", "DW 945;946", "DK 69": a road number, not a street name. */
export function isRouteNumber(name: string): boolean {
  return /^D[WK]\s*\d/.test(name.trim());
}

/** "DW 945;946" → "DW 945 / 946". */
export function formatRouteNumber(name: string): string {
  return name.trim().replace(/\s*;\s*/g, ' / ');
}

/** Titles in front of a patron's name, shortened as Polish street plates write them. */
const TITLE_SHORT: Record<string, string> = {
  Kardynała: 'Kard.',
  Generała: 'Gen.',
  Księdza: 'Ks.',
  Marszałka: 'Marsz.',
  Hetmana: 'Hetm.',
  Biskupa: 'Bp.',
  Profesora: 'Prof.',
  Doktora: 'Dr.',
  Pułkownika: 'Płk.',
  Majora: 'Mjr.',
  Porucznika: 'Por.',
  Świętego: 'Św.',
  Świętej: 'Św.',
};

/** Given names (genitive) that a plate shortens to an initial before a surname. */
const GIVEN_NAMES = new Set(
  (
    'Adama Aleksandra Andrzeja Antoniego Bolesława Cypriana Ernesta Feliksa Franciszka Gabrieli ' +
    'Henryka Ignacego Ildefonsa Jana Józefa Juliusza Kamila Karola Kazimierza Konstantego ' +
    'Krzysztofa Leopolda Marii Michała Mikołaja Stanisława Stefana Tadeusza Wincentego ' +
    'Władysława Wilhelma Wojciecha Zygmunta Marka Piotra Pawła Ludwika Elizy Emilii'
  ).split(' ')
);

/** Kings' and knights' bynames: "Kazimierza Wielkiego" keeps its given name whole. */
const BYNAMES = /^(Wielkiego|Chrobrego|Krzywoustego|Łokietka|Warneńczyka|Czarnego|Śmiałego|Kędzierzawego)$/;

/**
 * Shorter spellings of a street's main name, longest first, as real plates shorten long
 * names: titles first ("Kard. Stefana Wyszyńskiego"), then given names to initials ("Kard.
 * S. Wyszyńskiego"). Names with nothing to shorten return just themselves.
 */
export function streetNameForms(main: string): string[] {
  const forms = [main];
  const words = main.split(' ');
  const titled = words.map((w) => TITLE_SHORT[w] ?? w);
  if (titled.join(' ') !== main) forms.push(titled.join(' '));
  const last = words[words.length - 1];
  if (words.length >= 2 && !BYNAMES.test(last) && !/^[IVX]+$/.test(last) && !words.some((w) => /^[IVX]+$/.test(w))) {
    const initials = titled.map((w, i) => (i < words.length - 1 && GIVEN_NAMES.has(w) ? `${w[0]}.` : w));
    const joined = initials.join(' ');
    if (joined !== forms[forms.length - 1]) forms.push(joined);
  }
  return forms;
}

/**
 * Splits a street name for display, or null when there is no street name to show (unnamed
 * roads and road numbers: those never get a street plate).
 */
export function splitStreetName(raw: string | null | undefined): StreetName | null {
  const name = (raw ?? '').trim();
  if (PLACEHOLDER_NAMES.has(name) || isRouteNumber(name)) return null;
  const m = /^ul\.\s+(.*)$/.exec(name);
  if (!m) return { prefix: '', main: name, full: name };
  const rest = m[1];
  // OSM data here writes "ul. Aleja ...", "ul. Rondo ...", "ul. Osiedle ...": not streets
  const aleja = /^Aleja\s+(.*)$/.exec(rest);
  if (aleja) return { prefix: 'al.', main: aleja[1], full: `al. ${aleja[1]}` };
  const osiedle = /^Osiedle\s+(.*)$/.exec(rest);
  if (osiedle) return { prefix: 'os.', main: osiedle[1], full: `os. ${osiedle[1]}` };
  if (/^(Rondo|Plac)\b/.test(rest)) return { prefix: '', main: rest, full: rest };
  return { prefix: 'ul.', main: rest, full: `ul. ${rest}` };
}
