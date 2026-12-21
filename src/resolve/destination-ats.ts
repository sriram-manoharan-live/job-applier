/**
 * Application systems that are recognised from the employer link but have no driver yet (R49).
 * The resolver reports them so the candidate knows what the board pointed to.
 */
const destinations: ReadonlyArray<readonly [string, RegExp]> = [
  // A Lever posting has its own driver and resolves before this; any other Lever page is only recognised.
  ["lever", /(?:^|\.)lever\.co$/],
  ["smartrecruiters", /(?:^|\.)smartrecruiters\.com$/],
  ["workable", /(?:^|\.)workable\.com$/],
  ["icims", /(?:^|\.)icims\.com$/],
  ["oracle", /(?:^|\.)(?:taleo\.net|oraclecloud\.com)$/],
  ["successfactors", /(?:^|\.)(?:successfactors\.(?:com|eu)|sapsf\.(?:com|eu))$/],
  ["bamboohr", /(?:^|\.)bamboohr\.com$/],
  ["rippling", /(?:^|\.)rippling\.com$/],
  ["recruitee", /(?:^|\.)recruitee\.com$/],
  ["teamtailor", /(?:^|\.)teamtailor\.com$/],
  ["jazzhr", /(?:^|\.)(?:applytojob\.com|jazz\.co)$/],
  ["breezy", /(?:^|\.)breezy\.hr$/],
  ["personio", /(?:^|\.)personio\.(?:de|com)$/],
  ["gem", /(?:^|\.)gem\.com$/],
  ["dover", /(?:^|\.)dover\.com$/],
  ["pinpoint", /(?:^|\.)pinpointhq\.com$/],
  ["ukg", /(?:^|\.)(?:ultipro\.com|ukg\.com)$/],
  ["adp", /(?:^|\.)adp\.com$/],
  ["paylocity", /(?:^|\.)paylocity\.com$/],
  ["dayforce", /(?:^|\.)dayforcehcm\.com$/],
  // R54. A posting with a driver resolves before this; their boards and other pages are only recognised.
  ["zohorecruit", /(?:^|\.)zohorecruit\.(?:com|eu|in|com\.au|jp|ca|sa|com\.cn)$/],
  ["manatal", /(?:^|\.)careers-page\.com$/],
  ["comeet", /(?:^|\.)comeet\.(?:com|co)$/],
  ["freshteam", /(?:^|\.)freshteam\.com$/],
  ["paycom", /(?:^|\.)paycomonline\.(?:net|com)$/],
  ["paycor", /(?:^|\.)recruitingbypaycor\.com$/],
  ["clearcompany", /(?:^|\.)(?:clearcompany\.com|hrmdirect\.com)$/],
  ["applicantpro", /(?:^|\.)applicantpro\.com$/],
  ["bullhorn", /(?:^|\.)bullhornstaffing\.com$/],
  ["ceipal", /(?:^|\.)ceipal\.com$/],
];

export function detectDestinationAts(url: URL): string | undefined {
  const host = url.hostname.replace(/\.$/, "");
  return destinations.find(([, pattern]) => pattern.test(host))?.[0];
}
