const assert = require('node:assert/strict');
const { test } = require('node:test');
const { tracker } = require('./tracker');

function timed(id, start, end, date = '2026-12-31') {
  return { id, date, timing: { start, end, breakMinutes: 0 }, type: 'paid', jobId: 'original-job' };
}

test('worked times block duplicates, partial overlaps and containment across jobs', () => {
  const app = tracker();
  const saved = timed('one', '09:00', '17:00');
  saved.timing.breakMinutes = 60;
  for (const [start, end] of [['09:00', '17:00'], ['08:00', '09:01'], ['16:59', '18:00'],
    ['12:00', '12:30'], ['08:00', '18:00']]) {
    const candidate = timed('two', start, end);
    assert.equal(app.conflictingShift(candidate, [saved]), saved);
    candidate.jobId = 'another-job';
    assert.equal(app.conflictingShift(candidate, [saved]), saved);
  }
  assert.ok(!app.conflictingShift({ ...saved }, [saved]));
  assert.ok(!app.conflictingShift(timed('two', '17:00', '18:00'), [saved]));
});

test('overnight work blocks the next morning in either entry order, including visa-only work', () => {
  const app = tracker();
  const night = timed('night', '22:00', '03:00');
  const morning = { ...timed('morning', '02:59', '05:00', '2027-01-01'), type: 'other', jobId: undefined };
  assert.equal(app.conflictingShift(morning, [night]), night);
  assert.equal(app.conflictingShift(night, [morning]), morning);
  morning.timing.start = '03:00';
  assert.ok(!app.conflictingShift(morning, [night]));
  night.timing.end = morning.timing.start = '00:00';
  assert.doesNotThrow(() => app.checkWorkedSpans([morning, night]));
});

test('scheduled shifts are checked when logged, and a conflicting backup is rejected before restore', () => {
  const app = tracker();
  const worked = { ...timed('one', '09:00', '17:00'), hours: 8, visa: 8 };
  const planned = { ...worked, id: 'two', scheduled: true, rosterSlot: worked.date + 'T09:00-17:00' };
  const model = { ...app.data, shifts: [worked, planned] };
  assert.doesNotThrow(() => app.validate(model));
  assert.ok(!app.conflictingShift(planned, [worked]));
  assert.ok(!app.conflictingShift(worked, [planned]));
  delete planned.scheduled;
  assert.equal(app.conflictingShift(planned, [worked]), worked);
  assert.throws(() => app.prepareRestore(JSON.stringify(model)), /Worked shifts overlap/);
  assert.doesNotThrow(() => app.validate(model, { allowExistingOverlaps: true }));
});

test('equal durations prompt only for possible duplicate work without comparable times', () => {
  const app = tracker();
  const manual = { id: 'one', date: '2026-12-31', jobId: 'original-job', hours: 4, type: 'paid' };
  const timedShift = { ...timed('two', '10:00', '14:00'), hours: 4 };
  assert.ok(app.possibleDuplicate(timedShift, [manual]));
  assert.ok(app.possibleDuplicate({ ...manual, id: 'three' }, [manual]));
  assert.ok(!app.possibleDuplicate(manual, [manual]));
  assert.ok(!app.possibleDuplicate({ ...timedShift, id: 'three' }, [timedShift]));
  assert.ok(!app.possibleDuplicate({ ...timedShift, scheduled: true }, [manual]));
  assert.ok(!app.possibleDuplicate({ ...timedShift, jobId: 'other' }, [manual]));
});
