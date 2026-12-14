/** Parameters that only identify where a click came from. Job identifiers (gh_jid, p, jk, id, ...) are never listed. */
const tracking = /^(?:utm_.+|gclid|fbclid|msclkid|mc_[ce]id|_hs(?:enc|mi)|gh_src|lever-.+|trk|trackingid|refid|ref|src|source|iis|iisn|ccuid|jobpipeline|from|vjs|tk|alid|cid|ved|usg|searchid|mstr_dist|siteid|cbrecursioncnt|ckey)$/i;

/** A copy of the URL without tracking parameters or fragment. Kept parameters keep their original encoding. */
export function stripTracking(input: URL): URL {
  const url = new URL(input);
  const kept = url.search.slice(1).split("&").filter((pair) => {
    const name = new URLSearchParams(pair).keys().next().value;
    return name !== undefined && !tracking.test(name);
  });
  url.search = kept.join("&");
  url.hash = "";
  return url;
}
