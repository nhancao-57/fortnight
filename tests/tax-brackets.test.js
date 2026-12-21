const assert = require('node:assert/strict');
const { test } = require('node:test');
const { blankTracker } = require('./tracker');

const brackets = [
  { year: 2026, threshold: 0, rate: 0 },
  { year: 2026, threshold: 18200, rate: 15 },
  { year: 2026, threshold: 45000, rate: 30 },
  { year: 2025, threshold: 0, rate: 12.5 }
];

test('brackets sort by year and threshold and survive backup and cloud round trips', () => {
  const app = blankTracker();
  app.data.settings.taxBrackets = brackets.slice().reverse();
  const restored = app.prepareRestore(JSON.stringify(app.data));
  assert.deepEqual(structuredClone(restored.settings.taxBrackets), brackets);
  const rows = app.toRows('owner', restored);
  assert.deepEqual(structuredClone(rows.tax_brackets[1]),
    { user_id: 'owner', fy_start_year: 2026, threshold: 18200, rate_percent: 15 });
  assert.deepEqual(structuredClone(app.fromRows(rows).settings.taxBrackets), brackets);
  const edited = structuredClone(restored);
  edited.settings.taxBrackets[1].rate = 15.75;
  edited.settings.taxBrackets.splice(2, 1);
  const changes = app.planChanges(rows, app.toRows('owner', edited));
  assert.equal(changes.length, 2);
  assert.equal(changes[0].prev.threshold, 18200);
  assert.equal(changes[0].next.rate_percent, 15.75);
  assert.equal(changes[1].prev.threshold, 45000);
  assert.equal(changes[1].next, null);
});

test('older backups and drafts preserve existing brackets, explicit empty schedules clear them', () => {
  const app = blankTracker();
  const older = structuredClone(app.data);
  delete older.settings.taxBrackets;
  const base = app.toRows('owner', app.data);
  delete base.tax_brackets;
  app.data.settings.taxBrackets = brackets;
  const account = { id: 'owner', base: app.toRows('owner', app.data) };
  app.sessionStorage = { getItem: () => JSON.stringify({ data: older, base }) };
  const draft = app.readDraft(account);
  assert.deepEqual(structuredClone(draft.data.settings.taxBrackets), brackets);
  assert.equal(app.planChanges(draft.base, app.toRows('owner', draft.data)).length, 0);
  assert.deepEqual(structuredClone(app.prepareRestore(JSON.stringify(older)).settings.taxBrackets), brackets);
  older.settings.taxBrackets = [];
  assert.equal(app.prepareRestore(JSON.stringify(older)).settings.taxBrackets.length, 0);
});

test('invalid tax brackets and duplicate thresholds in a single year are rejected', () => {
  const app = blankTracker();
  for (const invalid of [
    { year: 2100 }, { year: '2026' }, { threshold: -1 }, { threshold: 1.005 },
    { rate: -1 }, { rate: 101 }, { rate: null }, { rate: 0.001 }
  ]) {
    assert.throws(() => app.validateTaxBrackets([{ ...brackets[0], ...invalid }]));
  }
  assert.throws(() => app.validateTaxBrackets([...brackets, brackets[0]]), /different threshold/);
});

test('estimate uses the selected report gross and PAYG, including unknown withholding', async () => {
  const app = blankTracker();
  const report = { fy_start_year: 2026, gross: '29900.00', status: 'ytd' };
  for (const withholding of [4836, 0, null]) {
    const estimate = { income_tax: 1755, refund: null, payable: null };
    app.cloud.rpc = (name, args) => {
      assert.equal(name, 'estimate_financial_year_tax');
      assert.deepEqual(structuredClone(args), {
        p_fy_start_year: 2026, p_taxable_income: 29900, p_payg_withheld: withholding
      });
      return { single: async () => ({ data: estimate }) };
    };
    assert.equal(await app.fetchTaxEstimate(report, withholding), estimate);
  }
  app.cloud.rpc = () => ({ single: async () => ({ error: { message: 'Unavailable' }, status: 503 }) });
  await assert.rejects(app.fetchTaxEstimate(report, 0), /Unavailable/);
});

test('refund, owing, settled and unknown balances remain distinct', () => {
  const app = blankTracker();
  assert.deepEqual(structuredClone(app.taxBalance({ refund: 3081, payable: 0 })),
    { label: 'Estimated refund', amount: 3081 });
  assert.deepEqual(structuredClone(app.taxBalance({ refund: 0, payable: 100 })),
    { label: 'Estimated tax owing', amount: 100 });
  assert.deepEqual(structuredClone(app.taxBalance({ refund: 0, payable: 0 })),
    { label: 'No balance owing', amount: 0 });
  assert.equal(app.taxBalance({ refund: null, payable: null }), null);
});
