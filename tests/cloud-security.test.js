const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { blankTracker } = require('./tracker');

const root = join(__dirname, '../fortnight');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const origin = html.match(/connect-src (https:\/\/[^"; ]+)/)[1];

test('browser scripts are local and the pinned SDK matches its integrity attribute', () => {
  assert.match(html, /script-src 'self';/);
  assert.match(html, /form-action 'none';/);
  for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) {
    assert.match(src, /^(vendor\/)?[\w.-]+\.js$/);
  }
  const [, file, digest] = html.match(/<script src="(vendor\/[^"]+)"\s+integrity="sha384-([^"]+)"/);
  assert.equal(createHash('sha384').update(readFileSync(join(root, file))).digest('base64'), digest);
});

test('only the configured HTTPS destination receives requests, with redirects and caching disabled', async () => {
  const app = blankTracker();
  const sent = [];
  app.fetch = async (input, init) => {
    sent.push(new Request(input, init));
    return new Response('ok');
  };
  for (const input of ['http://' + new URL(origin).host, new URL('https://example.test/'),
    new Request('https://other.example.test/'), origin + '.example.test']) {
    await assert.rejects(app.fetchCloudRequest(input), /destination/);
  }
  assert.equal(sent.length, 0);
  const inputs = [origin + '/auth/v1/token', new URL(origin + '/rest/v1/shifts'),
    new Request(origin + '/rest/v1/rpc/estimate_financial_year_tax'), origin + '/functions/v1/humanforce-roster'];
  for (const input of inputs) {
    await app.fetchCloudRequest(input, {
      headers: { Authorization: 'Bearer session' }, cache: 'default', credentials: 'include', redirect: 'follow'
    });
  }
  assert.equal(sent.length, inputs.length);
  for (const req of sent) {
    assert.equal(req.headers.get('Authorization'), 'Bearer session');
    assert.equal(req.redirect, 'error');
    assert.equal(req.credentials, 'omit');
    assert.equal(req.cache, 'no-store');
    assert.equal(req.referrerPolicy, 'no-referrer');
  }
});

test('gateway compatibility retry only adds the publishable key to a known data route', async () => {
  const app = blankTracker();
  const sent = [];
  app.fetch = async (input, init) => {
    sent.push(new Request(input, init));
    return Response.json({ message: 'No API key found in request' }, { status: 401 });
  };
  for (const path of ['/auth/v1/token', '/functions/v1/humanforce-roster', '/rest/v1/shifts']) {
    await app.fetchCloudRequest(origin + path, { headers: { Authorization: 'Bearer private-session' } });
  }
  assert.equal(sent.length, 4);
  assert.deepEqual(sent.slice(0, 3).map(r => new URL(r.url).search), ['', '', '']);
  const retry = sent.at(-1);
  const url = new URL(retry.url);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, '/rest/v1/shifts');
  assert.match(url.search, /^\?apikey=sb_publishable_[\w-]+$/);
  assert.equal(retry.headers.get('Authorization'), 'Bearer private-session');
  assert.equal(retry.redirect, 'error');
  assert.equal(retry.cache, 'no-store');
});

test('roster validation happens before transmission and errors never echo the private link', async () => {
  const app = blankTracker();
  const account = app.trackerAccount;
  account.ready = true;
  app.renderForecast = () => {};
  const sent = [];
  app.cloud.functions = { invoke: async (_, { body }) => {
    sent.push(body.url);
    throw Error(body.url);
  } };
  for (const url of ['not a link', 'http://humanforce.com/calendar', 'https://humanforce.com.example.test/',
    'https://login@humanforce.com/', 'https://humanforce.com:8443/']) {
    await app.refreshHumanforce(account, url);
  }
  assert.equal(sent.length, 0);
  account.roster.url = 'webcal://team.humanforce.com/feed?key=private-link#fragment';
  await app.refreshHumanforce(account);
  assert.deepEqual(sent, ['https://team.humanforce.com/feed?key=private-link']);
  assert.doesNotMatch(account.roster.message, /private-link/);
});

test('tracker rejects records for a different owner before using them', async () => {
  const app = blankTracker();
  app.cloud.from = () => ({
    select() { return this; }, eq() { return this; }, order() { return this; },
    range() { return { data: [{ user_id: 'different' }], count: 1 }; }
  });
  await assert.rejects(app.readTable({ id: 'current' }, 'shifts'), /owner/);
});
