/** What each path parameter may be. A segment that fails is no match: nothing else ever reaches a handler. */
const PARAMS: Record<string, RegExp> = {
  id: /^[a-f0-9]{8,64}$/,
  n: /^\d{1,3}$/,
  source: /^(?:linkedin|resume)$/,
};

export interface Route<H> {
  method: string;
  pattern: string;
  handler: H;
}

export type Match<H> =
  | { route: Route<H>; params: Record<string, string> }
  | { route: undefined; methodNotAllowed: boolean };

function matchPath(pattern: string, path: string): Record<string, string> | undefined {
  const want = pattern.split('/');
  const have = path.split('/');
  if (want.length !== have.length) return undefined;
  const params: Record<string, string> = {};
  for (const [index, part] of want.entries()) {
    const segment = have[index]!;
    if (!part.startsWith(':')) {
      if (part !== segment) return undefined;
      continue;
    }
    // Raw segment, not decoded: an escaped `/`, `.` or NUL simply fails the pattern.
    if (!PARAMS[part.slice(1)]!.test(segment)) return undefined;
    params[part.slice(1)] = segment;
  }
  return params;
}

export function match<H>(routes: Route<H>[], method: string, path: string): Match<H> {
  let methodNotAllowed = false;
  for (const route of routes) {
    const params = matchPath(route.pattern, path);
    if (!params) continue;
    if (route.method === method) return { route, params };
    methodNotAllowed = true;
  }
  return { route: undefined, methodNotAllowed };
}
