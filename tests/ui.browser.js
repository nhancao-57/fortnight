// Run with Playwright and its browsers installed: node --test tests/ui.browser.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { chromium, webkit } = require('playwright');

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' tracker navigation', async t => {
    const browser = await engine.launch(engine === chromium ? { channel: process.env.CHROME_CHANNEL } : {});
    t.after(() => browser.close());
    for (const [width, height, touch] of [[320, 568, true], [844, 390, true], [820, 1180, true], [1024, 556, false]]) {
      await t.test(width + ' x ' + height, async t => {
        const page = await browser.newPage({
          viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce'
        });
        t.after(() => page.close());
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        // Exercise the local UI without a session, remote requests or persistent data.
        await page.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin !== 'http://localhost' || url.pathname.startsWith('/vendor/')) return route.abort();
          return route.fulfill({ path: join(__dirname, '../fortnight', url.pathname) });
        });
        await page.goto('http://localhost/index.html');
        const viewport = await page.locator('meta[name=viewport]').getAttribute('content');
        assert.equal(viewport.includes('maximum-scale=1'), touch);
        assert.equal(viewport.includes('user-scalable=no'), touch);
        assert.equal(await page.evaluate(() => {
          const pinch = new Event('gesturestart', { bubbles: true, cancelable: true });
          document.body.dispatchEvent(pinch);
          return pinch.defaultPrevented;
        }), touch);
        await page.evaluate(() => {
          applySession(null);
          trackerAccount = { ready: true, dismissedShiftReminders: new Map() };
          data.shifts.push({ id: 'sample', date: today(), type: 'other', hours: 2, visa: 2 });
          showPeriod(today());
          $('accountScreen').hidden = true;
          $('tracker').hidden = false;
        });
        assert.equal(await page.locator('.calendar-week:visible').count(), touch ? 1 : 2);
        if (touch) assert.equal(await page.locator('#calendar').evaluate(el => getComputedStyle(el).touchAction), 'pan-y');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.ok(await page.evaluate(() => {
          const row = document.querySelector('.day.today');
          $('week2Btn').click();
          $('current').click();
          return row.isConnected && row.offsetHeight > 0;
        }));

        await page.evaluate(() => {
          scrollTo(0, 0);
          $('shiftReminderMessage').textContent = 'Confirm hours for the shift that ended Wed 16 Dec at 15:00.';
          $('shiftReminder').hidden = false;
          $('appMenuToggle').click();
        });
        assert.ok(await page.locator('#signOut').evaluate(button => {
          const r = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }));
        await page.locator('#prev').focus();
        assert.equal(await page.locator('#appMenu').getAttribute('open'), null);

        await page.locator('#jump').click();
        const date = page.locator('#jumpDate');
        if (await date.evaluate(input => input.type === 'text')) {
          assert.equal(await date.evaluate(input => getComputedStyle(input).opacity), '1');
          await date.fill('2026-02-30');
          assert.equal(await date.evaluate(input => input.validity.valid), false);
        }
        await date.fill('2024-02-29');
        await page.locator('#jumpForm [type=submit]').click();
        await page.waitForFunction(() => !editorStack.length && !history.state?.fortnightView);
        assert.ok(await page.locator('[data-add-date="2024-02-29"]').isVisible());
        await page.locator('#current').click();
        assert.ok(await page.locator('.day.today').isVisible());

        if (!touch) {
          await page.locator('#appMenuToggle').click();
          await page.locator('#settingsBtn').click();
          const body = page.locator('#settingsDialog .modal-body');
          await body.waitFor();
          await body.evaluate(element => { element.scrollTop = 180; });
          await page.waitForFunction(() => editorStack.at(-1)?.route.scroll === 180);
          await page.goBack();
          await page.goForward();
          await body.waitFor();
          await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
          assert.equal(await body.evaluate(element => element.scrollTop), 180);
        }
        assert.deepEqual(errors, []);
      });
    }
  });
}
