const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { webcrypto } = require('node:crypto');
const vm = require('node:vm');

// Use the page's script order without starting a cloud session or a roster timer.
const appDir = join(__dirname, '../fortnight');
const html = readFileSync(join(appDir, 'index.html'), 'utf8');
const scripts = Array.from(html.matchAll(/<script src="(wage-[^"]+\.js)"/g), ([, file]) => file)
  .filter((file) => file !== 'wage-theme.js');

function blankTracker() {
  const context = vm.createContext({
    crypto: webcrypto, structuredClone, URL, Request, AbortSignal,
    document: {
      getElementById: () => ({ addEventListener() {} }),
      querySelectorAll: () => [],
      addEventListener() {}
    },
    window: { addEventListener() {} },
    matchMedia: () => ({}),
    setInterval() {},
    supabase: { createClient: () => ({ auth: { onAuthStateChange() {} } }) }
  });
  for (const file of scripts) {
    vm.runInContext(readFileSync(join(appDir, file), 'utf8'), context, { filename: file });
  }
  context.trackerAccount = vm.runInContext('trackerAccount = { roster: { shifts: new Map() } }', context);
  context.cloud = vm.runInContext('cloud', context);
  context.data = vm.runInContext('data', context);
  return context;
}

function tracker() {
  const context = blankTracker();
  context.data.jobs.push({
    id: 'original-job', name: 'Test job', startDate: '2020-01-01', rateOverrides: {},
    rates: [{
      effectiveFrom: '2020-01-01', weekday: 34.44, saturday: 39.27, sunday: 47.39,
      superRate: 12, allowance: 33.58, allowanceMode: 'every_fortnight',
      includeAllowance: true, withholdingScale: '2'
    }]
  });
  return context;
}

module.exports = { blankTracker, tracker };
