import { isDeepStrictEqual } from 'node:util';
import { markAiAnswer } from '../draft/provenance.ts';
import type { HomePaths } from '../home/layout.ts';
import { applyChanges, proposeProfileDiff } from '../importer/diff.ts';
import type { LlmProvider } from '../llm/provider.ts';
import { createRole, isRoleSlug, listRoles, RoleError, setDefaultRole, slugify, writeRoleFiles } from '../profile/index.ts';
import { readBase, roleState } from '../profile/roles.ts';
import { defaultResumePath, extractFacts, prepareResume } from '../resume/index.ts';
import { planSetup, runSetup, type SetupProposal, type SetupSettings } from './setup.ts';

export async function prepareBatch(home: HomePaths, titles: string, provider: LlmProvider, settings: SetupSettings, file = defaultResumePath(home)) {
  const roles = titles.split(',').map((name) => ({ title: name.trim(), slug: slugify(name) }));
  const used = new Set((await listRoles(home.root)).map(({ slug }) => slug));
  for (const { title, slug } of roles) {
    if (title.length > 100 || !isRoleSlug(slug) || used.has(slug)) throw new RoleError('Choose distinct new role names up to 100 characters, excluding base.');
    used.add(slug);
  }
  const original = await readBase(home.root);
  const resume = await prepareResume(file);
  const longest = roles.reduce((a, b) => a.title.length > b.title.length ? a : b);
  const planFor = async (base: typeof original.base) => {
    const state = await roleState(home.root, longest.slug, { base, baseAnswers: original.baseAnswers, role: { title: longest.title }, roleAnswers: {} });
    const profile = state.complete ? state.profile : state.partial;
    // Each role brief follows the same cached sources.
    const shared = { ...profile, title: '' };
    const plan = await planSetup({ home, profile: shared, brief: longest, provider, model: settings.model, pricing: settings.pricing, extracted: resume.text });
    return { plan, profile: shared };
  };
  const estimate = (await planFor(original.base)).plan.estimate.usd * roles.length;
  if (provider.kind === 'anthropic' && estimate > settings.maxSetupCostUsd) throw new RoleError('Estimated batch cost exceeds llm.maxSetupCostUsd.');
  const cost = provider.kind === 'anthropic' ? 'Estimated wizard cost $' + estimate.toFixed(2) + ' plus resume extraction' : 'Billed to your Claude plan';
  return { cost, async draft() {
    const { facts } = await extractFacts(resume, provider);
    const changes = proposeProfileDiff(original.base, facts);
    const base = applyChanges(original.base, changes, new Set(changes.map(({ id }) => id))).profile;
    const { profile, plan } = await planFor(base);
    let remaining = settings.maxSetupCostUsd;
    const proposals: (SetupProposal & { title: string; slug: string })[] = [];
    for (const { title, slug } of roles) {
      const proposal: SetupProposal = { answers: {}, records: {} };
      const stats = await runSetup({ home, source: { kind: 'role', home: home.root, role: slug }, profile, brief: { title },
        provider, settings: { ...settings, maxSetupCostUsd: remaining }, plan, proposal });
      remaining -= stats.usd;
      if (stats.capReached || remaining <= 0) throw new RoleError('Setup reached the cost cap. No roles were saved.');
      proposals.push({ title, slug, ...proposal });
    }
    return { changes, proposals, async save(selected: string[]) {
      const existing = await listRoles(home.root);
      const choices = proposals.filter(({ slug }) => selected.includes(slug));
      if (!choices.length || existing.some(({ slug }) => selected.includes(slug)) || !isDeepStrictEqual(original, await readBase(home.root))) {
        throw new RoleError('Select new roles and retry setup if the shared profile changed.');
      }
      for (const { title, slug, draft, answers, records } of choices) {
        const role = { title, ...(draft?.headline && { headline: draft.headline }), ...(draft?.summary && { summary: draft.summary }),
          ...(draft?.skills.length && { skills: draft.skills }) };
        await createRole(home.root, title);
        for (const [key, record] of Object.entries(records)) await markAiAnswer(home, 'role:' + slug, key, record);
        await writeRoleFiles(home.root, slug, { base, role, roleAnswers: answers });
      }
      const first = choices[0]!.slug;
      if (!existing.length) await setDefaultRole(home.root, first);
      return first;
    } };
  } };
}
