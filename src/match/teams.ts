/**
 * Who LKS Zarzecze can be drawn against: ten teams of Klasa B, grupa Żywiec (names only).
 *
 * Source: 90minut.pl league pages, read 2026-12-15, spelling as printed there.
 * - Season 2026/2027 (http://www.90minut.pl/liga/1/liga14896.html): the first eight, which are
 *   every other team of the group that season.
 * - Season 2025/2026 (http://www.90minut.pl/liga/1/liga14555.html): the last two, which have
 *   been promoted to Klasa A since.
 * The same pages list the home club as "Jezioro Żywieckie Zarzecze".
 */
export const HOME_TEAM = 'LKS Zarzecze';

export const OPPONENTS = [
  'Jeleśnianka Jeleśnia',
  'LKS Korbielów',
  'Orzeł II Łękawica',
  'LKS II Sopotnia',
  'GAPN Świnna',
  'Soła Żywiec',
  'Halny Przyborów',
  'LKS Pewel Ślemieńska',
  'GKS II Radziechowy-Wieprz',
  'Magura Bystra',
] as const;
