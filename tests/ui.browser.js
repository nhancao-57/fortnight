// Run with Playwright and its browsers installed: node --test tests/ui.browser.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { chromium, webkit } = require('playwright');

async function checkShiftNotes(page) {
  await page.evaluate(() => {
    writeCloud = async (account, model) => { account.base = toRows('sample', model); };
  });
  const note = page.getByRole('textbox', { name: 'Shift note (optional)' });
  const save = async expected => {
    await page.locator('#saveShift').click();
    await page.waitForFunction(() => !editorStack.length && !history.state?.fortnightView);
    assert.equal(await page.evaluate(() => trackerAccount.base.shifts.find(row => row.manual_hours === 3).notes), expected);
  };
  await page.locator('.day.today .add').click();
  assert.equal(await note.inputValue(), '');
  await page.locator('#shiftHours').fill('3');
  const text = 'Covered reception\nHanded keys to Sam';
  await note.fill(text);
  await save(text);

  const edit = page.locator('.day.today .edit').filter({ hasText: '3 h' });
  await edit.click();
  assert.equal(await note.inputValue(), text);
  await note.fill('Updated note');
  assert.ok(await page.evaluate(() => hasUnsavedEdits(editorStack.at(-1))));
  await save('Updated note');
  await edit.click();
  assert.equal(await note.inputValue(), 'Updated note');
  await note.fill('');
  await save(null);
}

async function checkMenuReturn(page) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // The swipe preview must be saved before the menu is ever painted.
  await page.evaluate(() => {
    const push = history.pushState;
    const resting = getComputedStyle(appMenuToggle).backgroundColor;
    window.menuAtNavigation = [];
    history.pushState = function (...args) {
      const style = getComputedStyle(appMenuToggle);
      window.menuAtNavigation.push(!appMenu.open && !appMenu.querySelector('.app-menu-panel').offsetWidth &&
        style.backgroundColor === resting && style.scale === 'none');
      return push.apply(this, args);
    };
  });
  for (const name of ['settings', 'reports']) {
    await page.locator('#appMenuToggle').tap();
    const menuKey = await page.evaluate(() => history.state?.fortnightView);
    assert.ok(menuKey);
    // Select during the opening animation, before the touch highlight expires.
    await page.locator('#' + name + 'Btn').tap({ force: true });
    const dialog = page.locator('#' + name + 'Dialog');
    await dialog.waitFor();
    assert.equal(await page.evaluate(() => history.state.fortnightView), menuKey);
    await page.goBack();
    await page.waitForFunction(() => !editorStack.length && !history.state?.fortnightView);
    assert.equal(await page.locator('.app-menu-panel').isVisible(), false);
    await dialog.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(await page.evaluate(() => window.menuAtNavigation), [true, true]);
  await page.goForward();
  await page.locator('#reportsForm [type=submit]').tap();
  await page.waitForFunction(() => !editorStack.length && !history.state?.fortnightView);
  await page.locator('#reportsDialog').waitFor({ state: 'hidden' });
  await page.locator('#appMenuToggle').tap();
  await page.locator('#appMenuToggle').tap();
  await page.waitForFunction(() => !appMenu.open && !history.state?.fortnightView);
}

async function checkPaymentFilter(page) {
  await page.evaluate(() => {
    const dates = ['2025-09-19', '2026-01-09', '2026-01-23'];
    const payments = dates.map((pay_date, i) => ({
      pay_date, period_start: periodFor(add(pay_date, -14)), job_id: 'sample',
      actual_pay_date: i ? null : pay_date, gross: 500, hours: 10, withholding_scale: '2'
    }));
    data.jobs.push({
      id: 'sample', name: 'Sample job', rates: [], payDates: { [payments[0].period_start]: dates[0] }
    });
    const years = [2025, 2024].map(year => ({
      fy_start_year: year, fy_start: year + '-07-01', report_through: (year + 1) + '-06-30',
      status: 'finalised', payment_count: year === 2025 ? 3 : 0, gross: year === 2025 ? 1500 : 0,
      hours: year === 2025 ? 30 : 0
    }));
    readTable = async (_, table, year) => table === 'financial_year_reports' ? years : year === 2025 ? payments : [];
    fetchTaxEstimate = async () => ({ income_tax: null });
    openReports();
  });
  const picker = page.getByRole('combobox', { name: 'Filter payments by month' });
  const rows = page.locator('#reportPayments button:visible');
  await picker.waitFor();
  assert.deepEqual(await picker.locator('option').allTextContents(), ['All months', 'January 2026', 'September 2025']);
  assert.equal(await picker.inputValue(), '');
  assert.equal(await rows.count(), 3);
  const annual = await page.locator('#reportSummary').textContent();
  const chart = await page.locator('#reportMonth').textContent();
  await picker.focus();
  await picker.selectOption('2025-09');
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.locator('time').getAttribute('datetime'), '2025-09-19');
  assert.equal(await page.locator('#paymentCount').textContent(), '1 payment');
  assert.doesNotMatch(await page.locator('#reportFootnote').textContent(), /scheduled payday/);
  assert.equal(await page.locator('#reportSummary').textContent(), annual);
  assert.equal(await page.locator('#reportMonth').textContent(), chart);
  assert.ok(await picker.evaluate(el => el.offsetHeight >= 44 && el.closest('dialog').scrollTop === 0));
  await rows.click();
  await page.locator('[data-close=payDateDialog]').click();
  await page.waitForFunction(() => history.state?.fortnightView === reportRoute.key);
  await page.evaluate(() => loadReports());
  assert.equal(await picker.inputValue(), '2025-09');
  await picker.selectOption('');
  assert.equal(await rows.count(), 3);
  await picker.selectOption('2026-01');
  assert.equal(await rows.count(), 2);
  await page.locator('#reportYear').selectOption('2024');
  await page.locator('#reportEmpty').waitFor();
  assert.equal(await picker.isVisible(), false);
  await page.locator('#reportYear').selectOption('2025');
  await picker.waitFor();
  assert.equal(await picker.inputValue(), '');
  await page.locator('#reportsForm [type=submit]').click();
  await page.waitForFunction(() => !editorStack.length && !history.state?.fortnightView);
}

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
        await checkShiftNotes(page);
        await checkPaymentFilter(page);
        if (touch) await checkMenuReturn(page);

        if (!touch) {
          await page.locator('#appMenuToggle').click();
          await page.locator('#settingsBtn').click();
          const body = page.locator('#settingsDialog .modal-body');
          // Let WebKit finish scrolling the autofocus heading into view.
          const waitForLayout = async () => {
            await body.waitFor();
            await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
          };
          await waitForLayout();
          await body.evaluate(element => { element.scrollTop = 180; });
          await page.waitForFunction(() => editorStack.at(-1)?.route.scroll === 180);
          await page.goBack();
          await page.goForward();
          await waitForLayout();
          assert.equal(await body.evaluate(element => element.scrollTop), 180);
        }
        assert.deepEqual(errors, []);
      });
    }
  });
}
