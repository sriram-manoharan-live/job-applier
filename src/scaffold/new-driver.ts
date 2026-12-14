/**
 * `apply new-driver <name>` (R48): the files a new ATS driver starts from. A spec with placeholder
 * rules, a driver that is the kit's conservative walk over it, a synthetic fixture form, a mock-ATS
 * flow stub and the unit and integration tests. Nothing existing is ever overwritten.
 */
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The checkout this module lives in. */
export const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

const namePattern = /^[a-z][a-z0-9-]{1,30}$/;
/** Directory names under src/drivers that are not drivers, or are taken by the kit itself. */
const reserved = new Set(['kit', 'generic', 'registry', 'submit']);

export interface Scaffold {
  /** Paths written, relative to the root. */
  files: string[];
  /** What is left for the author to do by hand. */
  next: string[];
}

/** Why a name cannot be a new driver, or undefined when it can. */
export function invalidName(name: string): string | undefined {
  if (!namePattern.test(name)) return 'a driver name is 2 to 31 lower-case letters, digits and dashes, starting with a letter';
  if (reserved.has(name)) return `"${name}" is reserved`;
  return undefined;
}

const camel = (name: string) => name.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
const title = (name: string) => name.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');

/** The file contents, by path relative to the root. */
export function templates(name: string): Record<string, string> {
  const spec = `${camel(name)}Spec`;
  const host = `jobs.${name}.example`;
  return {
    [`src/drivers/${name}/spec.ts`]: `// ${title(name)} as data (R48). Replace the placeholders with what \`apply capture --report\` shows
// on a real posting: its host and path, its form's own markers, its buttons and its mail senders.
import { defineSpec } from '../kit/spec.ts';

export const ${spec} = defineSpec({
  ats: '${name}',
  name: '${title(name)}',
  urls: {
    hosts: ['${host}'],
    path: /^\\/([\\w-]+)\\/jobs\\/([\\w-]+)$/,
    // Add '${name}' to DetectableAts in src/types.ts, then drop the cast.
    target: (host, [tenant, jobId]) =>
      ({ ats: '${name}' as never, tenant: tenant!, jobId: jobId!, applyUrl: \`https://\${host}/\${tenant!}/jobs/\${jobId!}\` }),
  },
  markers: { selectors: ['form#${name}-application'] },
  // Labels or data-automation-ids to profile paths, for fields the shared synonyms do not know.
  fields: { labels: {}, automationIds: {} },
  pages: { review: ['[data-review-summary]'] },
  buttons: {
    advance: [],
    final: [],
    dangerous: [{ class: 'submit', selector: '#${name}-submit' }],
  },
  verificationSenders: ['no-reply@${host}'],
  accountWall: [],
});
`,
    [`src/drivers/${name}/index.ts`]: `// ${title(name)} driver (R48): the kit's conservative walk over its spec. Add hooks as the ATS needs
// them: \`widgets\` for custom controls, \`steps\` for its own page code, \`submitApplication\` for R17.
import { defineDriver } from '../kit/define.ts';
import { ${spec} } from './spec.ts';

export default defineDriver(${spec});
`,
    [`test/fixtures/${name}/apply.html`]: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title(name)} application (synthetic fixture)</title>
</head>
<body>
  <main>
    <h1>Apply</h1>
    <form id="${name}-application" onsubmit="return false">
      <p><label for="first-name">First name</label> <input id="first-name" name="first-name" required></p>
      <p><label for="last-name">Last name</label> <input id="last-name" name="last-name" required></p>
      <p><label for="email">Email</label> <input id="email" name="email" type="email" required></p>
      <button type="button" id="${name}-submit">Submit application</button>
    </form>
  </main>
</body>
</html>
`,
    [`test/mock-ats/flows/${name}.json`]: `${JSON.stringify({
      ats: name,
      page: `/${name}/apply.html`,
      submit: `#${name}-submit`,
      todo: `Add '${name}' to MOCK_ATSES in test/mock-ats/server.ts and its submit control to test/mock-ats/public/mock.js.`,
    }, null, 2)}\n`,
    [`test/unit/drivers/${name}.test.ts`]: `import { describe, expect, it } from 'vitest';
import driver from '../../../src/drivers/${name}/index.ts';
import { validateSpec } from '../../../src/drivers/kit/spec.ts';
import { ${spec} } from '../../../src/drivers/${name}/spec.ts';

describe('[R48] the ${name} spec', () => {
  it('is valid', () => {
    expect(validateSpec(${spec})).toMatchObject({ ok: true });
  });

  it('matches its postings and nothing else', () => {
    expect(driver.matches(new URL('https://${host}/acme/jobs/1'))).toBe(true);
    expect(driver.matches(new URL('https://${host}/acme'))).toBe(false);
    expect(driver.matches(new URL('https://example.com/acme/jobs/1'))).toBe(false);
  });
});
`,
    [`test/integration/${name}.test.ts`]: `import { describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import driver from '../../src/drivers/${name}/index.ts';
import { ProfileSchema } from '../../src/profile/index.ts';
import type { StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

describe('[R48] the ${name} driver', () => {
  it('fills the fixture form and stops at review without submitting', async () => {
    const { page } = await openFixture('/${name}/apply.html');
    expect(await driver.confirm(page)).toBe(true);
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions });
    const results: StepResult[] = [];
    for await (const result of driver.steps({
      page, guard, mode: 'dry-run', appId: 'app', target: { ats: driver.ats, jobId: '1', applyUrl: page.url() },
      profile: ProfileSchema.parse(syntheticProfile({ dummy: true })),
    })) results.push(result);
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(await page.locator('#first-name').inputValue()).toBe('Taylor');
    expect(server().requests.filter((request) => request.method === 'POST')).toEqual([]);
  });
});
`,
  };
}

const exists = (file: string) => stat(file).then(() => true, () => false);

/** Writes a new driver's files under `root`; refuses a bad name or any file that is already there. */
export async function scaffoldDriver(name: string, root: string = repoRoot): Promise<Scaffold> {
  const problem = invalidName(name);
  if (problem) throw new Error(problem);
  if (await exists(path.join(root, 'src', 'drivers', name))) throw new Error(`src/drivers/${name} already exists`);
  const files = templates(name);
  const taken: string[] = [];
  for (const file of Object.keys(files)) if (await exists(path.join(root, file))) taken.push(file);
  if (taken.length > 0) throw new Error(`Not overwriting: ${taken.join(', ')}`);
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    // `wx`: a file that appeared since the check is still never replaced.
    await writeFile(path.join(root, file), content, { flag: 'wx' });
  }
  return {
    files: Object.keys(files),
    next: [
      `Add '${name}' to DetectableAts in src/types.ts and its marker to src/detect/markers/index.ts (specMarker(${camel(name)}Spec)).`,
      `Route its URLs in src/resolve/ats-url.ts with specTarget(${camel(name)}Spec, …).`,
      `Replace the placeholder rules in src/drivers/${name}/spec.ts from \`apply capture --report\` on a real posting.`,
      `Wire the mock-ATS flow described in test/mock-ats/flows/${name}.json.`,
    ],
  };
}
