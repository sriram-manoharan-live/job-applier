import { describe, expect, it } from 'vitest';
import taleo from '../../src/drivers/taleo/index.ts';
import fusion from '../../src/drivers/fusion/index.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { clicks, drive, packContext, packProfile, statuses } from '../support/pack.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const { openFixture } = useFixtureBrowser(useFixtureServer());
const profile = packProfile({ answers: { 'how many years of banking experience do you have': '3', 'electronic signature': 'Never' } });

for (const driver of [taleo, fusion]) {
  const path = '/' + driver.ats + '/apply.html';
  describe('[R49] ' + driver.ats, () => {
    it('fills the account step without requesting a code or creating an account', async () => {
      const { page } = await openFixture(path + (driver === taleo ? '?screen=posting' : '?screen=login'));
      expect(await driver.confirm(page)).toBe(true);
      const posts: string[] = [];
      page.on('request', request => { if (request.method() === 'POST') posts.push(request.url()); });
      const results = await drive(driver, packContext(page, driver));
      expect(results.at(-1)).toMatchObject({ kind: 'blocked', reason: 'account-required' });
      expect(statuses(results)['account.email']).toBe('filled');
      if (driver === taleo) expect(statuses(results)['account.password']).toBe('filled');
      expect(await clicks(page)).toEqual([]);
      expect(posts).toEqual([]);
    });

    it.each(['', '&reject=1'])('walks a verified session to review %s', async suffix => {
      const { page } = await openFixture(path + '?screen=personal' + suffix);
      const results = await drive(driver, packContext(page, driver, { profile }));
      expect(results.at(-1)).toMatchObject({ kind: 'review' });
      expect(await page.locator('[data-screen="review"]').isVisible()).toBe(true);
      expect(await clicks(page)).toEqual(Array(suffix ? 3 : 2).fill('Next'));
    });

    it('leaves an electronic signature to the candidate', async () => {
      const { page } = await openFixture(path + '?screen=questions');
      await page.locator('[hidden]#signature, label[for="signature"]').evaluateAll(nodes =>
        nodes.forEach(node => node.removeAttribute('hidden')));
      await drive(driver, packContext(page, driver, { profile }));
      expect(await page.locator('#signature').inputValue()).toBe('');
      expect(await clicks(page)).toEqual([]);
    });
  });
}
