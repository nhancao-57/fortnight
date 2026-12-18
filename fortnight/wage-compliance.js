'use strict';

const visaLimit = 48;

// Payroll stores hundredths of an hour. Keep the original minutes for visa checks
// unless a different visa total was entered. Decimal overrides can include partial minutes.
const visaTime = (minutes) => Number((minutes / 60).toFixed(8));
const eveningClock = new Intl.DateTimeFormat('en-AU', {
  timeZone: trackerTimeZone, hour: '2-digit', hourCycle: 'h23'
});
function clockChange(date, from, to) {
  if (from >= 180 || to < 120) return false;
  const evening = dateNumber(date) * DAY + DAY / 2;
  return eveningClock.format(evening) !== eveningClock.format(evening - DAY);
}
function overnight(timing) {
  return timing && timing.end < timing.start && timing.end !== '00:00';
}
function visaTotals(start, end, shifts, breakDates = new Set()) {
  const totals = { worked: 0, scheduled: 0, draft: 0 };
  const previous = add(start, -1);
  let onBreak = 0, uncertain = false, clockChanged = false;
  for (const { date, timing, visa, hours, scheduled, draft } of shifts) {
    if (date < previous || date > end || (date === previous && !overnight(timing))) continue;
    const minutes = timing && visa === hours ? timedMinutes(timing) : visa * 60;
    if (!minutes) continue;
    let counted = minutes;
    let breakMinutes = breakDates.has(date) ? minutes : 0;
    if (timing) {
      const from = clockMinutes(timing.start), to = clockMinutes(timing.end);
      if (date >= start) clockChanged ||= clockChange(date, from, to > from ? to : 1440);
      if (overnight(timing)) {
        const next = add(date, 1);
        const first = 1440 - from;
        const split = date === previous || date === end || breakDates.has(date) !== breakDates.has(next);
        // Break timing and visa overrides have no timestamp. At an edge, show the
        // most that could fall inside this window and flag the split for review.
        if (split && minutes !== first + to) uncertain = true;
        const before = Math.min(minutes, first);
        const after = Math.min(minutes, to);
        if (date === previous) counted = minutes > first + to ? minutes : after;
        if (date === end) counted = minutes > first + to ? minutes : before;
        if (next <= end) clockChanged ||= clockChange(next, 0, to);
        if (date === previous) breakMinutes = breakDates.has(next) ? counted : 0;
        else if (date === end) breakMinutes = breakDates.has(date) ? counted : 0;
        else if (breakDates.has(date) !== breakDates.has(next)) {
          breakMinutes = breakDates.has(date) ? minutes - after : minutes - before;
        }
      }
    }
    totals[draft ? 'draft' : scheduled ? 'scheduled' : 'worked'] += counted;
    onBreak += breakMinutes;
  }
  const { worked, scheduled, draft } = totals;
  return {
    hours: visaTime(worked + scheduled + draft),
    worked: visaTime(worked), scheduled: visaTime(scheduled), draft: visaTime(draft),
    breakHours: visaTime(onBreak), uncertain, clockChanged
  };
}
function visaWindows(a, b, { drafts = visibleRosterDrafts(), proposal } = {}) {
  const windows = [];
  const { courseBreaks } = data.settings;
  // Visible drafts already exclude dismissed and saved roster IDs. An edit replaces either source.
  let shifts = [...data.shifts, ...drafts];
  if (proposal) shifts = [...shifts.filter((x) => x.id !== proposal.id), proposal];
  // A Sunday night shift can also affect the fortnight starting the next day.
  if (dow(b) === 0 && shifts.some((x) => x.date === b && overnight(x.timing))) b = add(b, 1);
  for (let d = add(monday(a), -7); d <= b; d = add(d, 7)) {
    const end = add(d, 13);
    if (end < a) continue;
    const breakDates = new Set();
    for (let date = d; date <= end; date = add(date, 1)) {
      if (courseBreaks.some((entry) => entry.start <= date && date <= entry.end)) breakDates.add(date);
    }
    const totals = visaTotals(d, end, shifts, breakDates);
    const session = breakDates.size === 0 ? 'in-session' : breakDates.size === 14 ? 'break' : 'mixed';
    windows.push({ start: d, end, ...totals, session });
  }
  return windows;
}
function visaSummary(windows) {
  const busiest = (session) => windows.filter((w) => w.session === session).reduce(
    (busiest, fortnight) => !busiest || fortnight.hours > busiest.hours ? fortnight : busiest,
    null
  );
  const worst = busiest('in-session');
  const mixed = busiest('mixed');
  const warnings = [];
  const roster = trackerAccount?.roster;
  if (roster?.warning) warnings.push(roster.warning);
  const first = add(windows[0].start, -1), last = windows.at(-1).end;
  const relevant = (shift) => shift.date >= first && shift.date <= last;
  if (data.shifts.some((shift) => {
    const latest = shift.scheduled && roster?.shifts.get(shift.id);
    return latest && latest.rosterSlot !== shift.rosterSlot && (relevant(shift) || relevant(latest));
  })) warnings.push('Humanforce changed a scheduled shift. Check the saved times and date before taking more work.');
  if (windows.some((w) => w.uncertain)) warnings.push('Check overnight hours. The split uses the highest possible hours on each side of the boundary.');
  if (windows.some((w) => w.clockChanged)) warnings.push('Check actual hours across the daylight saving change. Times use the local clock.');
  if (mixed) {
    warnings.push(`Course break overlap · ${range(mixed.start, mixed.end)} · ${visaHoursText(mixed.hours)} including break dates. Review before taking more work.`);
  }
  return {
    worst, warnings, review: warnings.length > 0,
    mixedRisk: mixed?.hours > visaLimit,
    workedOver: windows.find((w) => w.session === 'in-session' && !w.uncertain && !w.clockChanged && w.worked > visaLimit)
  };
}
function visaHoursText(hours) {
  // Show minutes when rounding to hundredths would change a timed duration.
  if (Math.abs(round(hours) - hours) > 1e-8) {
    const minutes = Math.round(hours * 60);
    if (Math.abs(minutes / 60 - hours) < 1e-8) {
      return `${minutes >= 60 ? Math.floor(minutes / 60) + ' h ' : ''}${minutes % 60} min`;
    }
    if (round(hours) === visaLimit) return hours > visaLimit ? `>${visaLimit} h` : `<${visaLimit} h`;
  }
  return hrs(hours);
}
function visaBalance(hours) {
  const difference = Math.abs(hours - visaLimit);
  // Never round spare time up or an excess down when mixing decimal and timed shifts.
  const minutes = difference * 60;
  const whole = hours > visaLimit ? Math.ceil(minutes - 1e-6) : Math.floor(minutes + 1e-6);
  const amount = difference && minutes < 1 - 1e-6 ? '<1 min' : visaHoursText(whole / 60);
  return `${amount} ${hours > visaLimit ? 'over limit' : 'remaining'}`;
}
function visaBreakdown({ worked, scheduled, draft }) {
  const parts = [`${visaHoursText(worked)} worked`];
  if (scheduled) parts.push(`${visaHoursText(scheduled)} scheduled`);
  if (draft) parts.push(`${visaHoursText(draft)} in drafts`);
  return parts.join(' · ');
}

function renderCompliance(periodEnd, drafts) {
  const enabled = data.settings.compliance,
    st = $('status');
  $('complianceActive').hidden = !enabled;
  $('complianceOff').hidden = enabled;
  if (!enabled) {
    st.className = 'status off';
    st.textContent = 'Paused';
    return;
  }
  const windows = visaWindows(start, periodEnd, { drafts });
  const { worst, workedOver, review, warnings, mixedRisk } = visaSummary(windows);
  const risk = worst?.hours > visaLimit;
  const near = worst && worst.hours >= 42;
  st.className = 'status' + (risk || mixedRisk ? ' risk' : review || near ? ' caution' : !worst ? ' break' : '');
  st.textContent = workedOver ? 'Over limit' : risk ? 'Projected over limit' : mixedRisk ? 'Review 48 h limit' : review ? 'Review'
    : !worst ? 'Scheduled break' : worst.hours === visaLimit ? 'At limit' : 'Within limit';

  const breakNote = $('complianceBreakNote');
  breakNote.hidden = !review && Boolean(worst);
  breakNote.textContent = review ? warnings.join(' ') : 'All overlapping fortnights fall within scheduled course breaks.';
  $('complianceMeter').hidden = !worst;
  if (worst) {
    const breakdown = visaBreakdown(worst);
    const percent = Math.min((worst.hours / visaLimit) * 100, 100);
    $('barFill').setAttribute('stroke-dasharray', `${percent} 100`);
    $('barFill').style.visibility = percent ? 'visible' : 'hidden';
    $('bar').setAttribute('aria-valuenow', Math.min(worst.hours, visaLimit));
    $('bar').setAttribute('aria-valuetext', `${visaHoursText(worst.hours)} of ${visaLimit} h · ${breakdown}`);
    $('complianceHours').textContent = visaHoursText(worst.hours);
    $('complianceBreakdown').textContent = breakdown;
    $('remaining').textContent = review && !risk ? 'Review required' : visaBalance(worst.hours);
    $('remaining').classList.toggle('risk-text', risk);
    $('complianceNote').textContent = `Busiest in-session fortnight · ${range(worst.start, worst.end)}`;
    $('workedWarning').hidden = !workedOver || workedOver === worst;
    if (workedOver && workedOver !== worst) {
      $('workedWarning').textContent = `${visaHoursText(workedOver.worked)} already worked · ${range(workedOver.start, workedOver.end)}`;
    }
  }
  const el = $('windows');
  el.replaceChildren();
  for (const fortnight of windows) {
    const { start, end, hours, worked, scheduled, draft, breakHours, session } = fortnight;
    const overLimit = session !== 'break' && hours > visaLimit;
    let label = visaHoursText(hours);
    if (session === 'break') label += ' · Scheduled break';
    if (session === 'mixed') label += ` · ${visaHoursText(hours - breakHours)} in session · ${visaHoursText(breakHours)} on break · Review`;
    else if (fortnight.uncertain || fortnight.clockChanged) label += ' · Review times';
    else if (overLimit) label += worked > visaLimit ? ' · over limit' : ' · projected over limit';
    const row = node('li', 'window-row');
    row.append(
      node('span', '', range(start, end)),
      node('span', overLimit ? 'risk-text' : '', label)
    );
    if (scheduled || draft) row.append(node('span', 'window-breakdown muted', visaBreakdown(fortnight)));
    el.append(row);
  }
}
