import { urlSpecs } from "./ats-url.ts";

/** Parameters that only identify where a click came from. Job identifiers (gh_jid, p, jk, id, ...) are never listed. */
const tracking = /^(?:utm_.+|gclid|fbclid|msclkid|mc_[ce]id|_hs(?:enc|mi)|gh_src|lever-.+|trk|trackingid|refid|ref|src|source|iis|iisn|ccuid|jobpipeline|from|vjs|tk|alid|cid|ved|usg|searchid|mstr_dist|siteid|cbrecursioncnt|ckey)$/i;

/** Parameters an ATS names its postings by on this host (ADP's `cid`), which are never tracking there. */
const named = (host: string): string[] =>
  urlSpecs.flatMap(({ urls }) => urls.hosts?.includes(host) ? Object.keys(urls.query ?? {}) : []);

/** A copy of the URL without tracking parameters or fragment. Kept parameters keep their original encoding. */
export function stripTracking(input: URL): URL {
  const url = new URL(input);
  const own = named(url.hostname);
  const kept = url.search.slice(1).split("&").filter((pair) => {
    const name = new URLSearchParams(pair).keys().next().value;
    return name !== undefined && (!tracking.test(name) || own.includes(name));
  });
  url.search = kept.join("&");
  url.hash = "";
  return url;
}
