import type { Frame, Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { confirmationWatch } from '../../src/drivers/submit.ts';
import { useFixtureBrowser } from '../support/browser.ts';

const { newPage } = useFixtureBrowser();
const thanks = '<p>Thank you for applying!</p>';
/** What the ATS does after the candidate's click: adds its confirmation to the document. */
const show = (where: Page | Frame, html: string) => where.evaluate(`document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(html)})`);

describe('confirmationWatch (R34)', () => {
  it('turns true only for a confirmation that was not on the page at review', async () => {
    const page = await newPage();
    await page.setContent('<h1>Review</h1>');
    const confirmed = await confirmationWatch(page);
    expect(await confirmed()).toBe(false);
    await show(page, thanks);
    expect(await confirmed()).toBe(true);
  });

  it('ignores a confirmation that was already showing, and a hidden one', async () => {
    const page = await newPage();
    await page.setContent(`${thanks}<p hidden>Application submitted</p>`);
    const confirmed = await confirmationWatch(page);
    expect(await confirmed()).toBe(false);
  });

  it('watches an embedded application frame, and the page once the frame has gone', async () => {
    const page = await newPage();
    await page.setContent('<iframe id="app" srcdoc="<p>Review</p>"></iframe>');
    const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
    await frame.waitForLoadState();
    const confirmed = await confirmationWatch(page, frame);
    expect(await confirmed()).toBe(false);
    await show(frame, thanks);
    expect(await confirmed()).toBe(true);

    const again = await confirmationWatch(page, frame);
    // The frame already showed it when this watch began.
    expect(await again()).toBe(false);
    await page.evaluate("document.getElementById('app').remove()");
    await show(page, thanks);
    expect(await again()).toBe(true);
  });

  it('says no, rather than failing, once the page has closed', async () => {
    const page = await newPage();
    await page.setContent('<h1>Review</h1>');
    const confirmed = await confirmationWatch(page);
    await page.close();
    expect(await confirmed()).toBe(false);
  });

  it('has nothing to watch for when the page was already closed at review', async () => {
    const page = await newPage();
    await page.close();
    expect(await (await confirmationWatch(page))()).toBe(false);
  });
});
