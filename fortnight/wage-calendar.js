'use strict';

function weekStats(paid, projected, earned) {
  const stats = node('dl', 'week-stats');
  for (const [label, value] of [
    ['Paid hours', hourNumber(paid)],
    ['Projected', hourNumber(projected)],
    ['Earned', money(earned)]
  ]) {
    const stat = node('div');
    const title = node('dt', '', label);
    if (label === 'Projected') title.setAttribute('aria-label', 'Projected hours');
    stat.append(title, node('dd', '', value));
    stats.append(stat);
  }
  return stats;
}

function renderCalendar(drafts) {
  const host = $('calendar');
  const currentDate = today();
  const roster = trackerAccount?.roster;
  $('rosterStatus').hidden = !roster?.url;
  $('rosterStatus').textContent = roster?.message ?? '';
  $('addToday').hidden = currentDate < start || currentDate > add(start, 13);
  if ($('shiftActions').open) $('shiftActions').close();
  const focus = document.activeElement;
  host.replaceChildren();
  for (let w = 0; w < 2; w++) {
    const a = add(start, w * 7),
      b = add(a, 6),
      visible = [...inRange(a, b), ...inRange(a, b, drafts)],
      payable = visible.filter((x) => x.type === 'paid'),
      worked = payable.filter((x) => !x.scheduled && !x.draft),
      week = node('div', 'calendar-week'),
      header = node('div', 'week-header');
    const dates = `${fmt(a, { day: 'numeric', month: 'short' })} – ${fmt(b, { day: 'numeric', month: 'short' })}`;
    week.id = `calendarWeek${w + 1}`;
    $(`week${w + 1}Dates`).textContent = dates;
    let weeklyPay = 0;
    const grid = node('div', 'week-grid');
    for (let i = 0; i < 7; i++) {
      const d = add(a, i),
        k = kind(d),
        shifts = visible.filter((x) => x.date === d),
        day = node(
          'article',
          'day ' +
            (k === 'saturday' ? 'sat' : k === 'sunday' ? 'sun' : '') +
            (d === currentDate ? ' today' : '')
        );
      day.setAttribute(
        'aria-label',
        fmt(d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      );
      const top = node('div', 'day-top');
      top.append(
        node('span', 'day-name', fmt(d, { weekday: 'short' })),
        node('span', 'day-number', fmt(d, { day: 'numeric' }))
      );
      const content = node('div', 'day-content');
      day.append(top, content);
      if (d === currentDate) {
        day.setAttribute('aria-current', 'date');
        content.append(node('span', 'day-today', 'Today'));
      }
      if (shifts.length) {
        const wrap = node('div', 'day-shifts');
        for (const x of shifts) {
          const paid = x.type === 'paid';
          const job = jobFor(x.jobId);
          const planned = x.draft || x.scheduled;
          const latest = roster?.shifts.get(x.id);
          const changed = x.scheduled && latest && latest.rosterSlot !== x.rosterSlot;
          const label = x.draft ? 'Humanforce draft' : job?.name ?? 'Other work';
          const details = planned
            ? [x.scheduled && 'Scheduled', x.timing ? `${x.timing.start}–${x.timing.end}` : hrs(x.hours)]
              .filter(Boolean).join(' · ')
            : paid ? `${hrs(x.hours)} · ${money(rate(d, job))}/h` : `${hrs(x.hours)} visa`;
          const chip = node('div', planned ? 'shift roster-shift' : paid ? 'shift' : 'shift other');
          const edit = node('button', 'edit');
          edit.setAttribute('data-shift-id', x.id);
          edit.type = 'button';
          edit.title = x.draft ? 'Review draft' : 'Edit shift';
          edit.setAttribute('aria-describedby', 'shiftHint');
          edit.setAttribute('aria-keyshortcuts', 'Shift+F10');
          edit.append(
            node('span', 'shift-job', label),
            node('span', 'shift-details', changed ? `${details} · Roster changed` : details)
          );
          edit.setAttribute(
            'aria-label',
            `${x.draft ? 'Review' : 'Edit'} ${label} on ${d}, ${details}${changed ? ', roster changed' : ''}`
          );
          edit.onclick = () => openShift(d, x);
          const del = node('button', 'remove-shift', '×');
          del.type = 'button';
          del.title = x.draft ? 'Remove draft' : 'Remove shift';
          del.setAttribute('aria-label', x.draft ? `Remove Humanforce draft on ${d}, ${details}` : `Remove shift on ${d}`);
          del.onclick = () => removeShift(x.id, x.draft);
          chip.append(edit, del);
          wrap.append(chip);
        }
        content.append(wrap);
        const paid = worked.filter((x) => x.date === d);
        if (paid.length) {
          const hoursByJob = new Map();
          for (const shift of paid) {
            hoursByJob.set(shift.jobId, (hoursByJob.get(shift.jobId) ?? 0) + shift.hours);
          }
          const total = sum([...hoursByJob], ([id, hours]) => dailyWages(jobFor(id), d, hours));
          weeklyPay += total;
          const dayTotal = node('div', 'day-total');
          dayTotal.append(node('span', 'day-hours', `${hrs(sum(paid, (x) => x.hours))} · `), money(total));
          content.append(dayTotal);
        }
      } else {
        content.append(node('span', 'day-empty', 'No shifts'));
      }
      const btn = node('button', 'add');
      btn.setAttribute('data-add-date', d);
      btn.append(node('span', 'add-label', '+ Add shift'));
      btn.type = 'button';
      btn.disabled = !isDate(d);
      btn.setAttribute('aria-label', 'Add shift on ' + d);
      btn.onclick = () => openShift(d);
      day.append(btn);
      grid.append(day);
    }
    const paidHours = sum(worked, (x) => x.hours);
    const projectedHours = sum(payable, (x) => x.hours);
    const summary = [`${hrs(paidHours)} paid`];
    if (payable.length > worked.length) summary.push(`${hrs(projectedHours)} projected`);
    summary.push(money(weeklyPay));
    header.append(
      node('strong', '', `Week ${w + 1} · ${dates}`),
      node('span', 'week-summary', summary.join(' · ')),
      weekStats(paidHours, projectedHours, weeklyPay)
    );
    week.append(header, grid);
    host.append(week);
  }
  selectWeek(selectedWeek);
  replacementCalendarButton(focus)?.focus({ preventScroll: true });
  renderShiftReminder(drafts);
}

// Saves and roster refreshes rebuild the calendar, including the focused row.
function replacementCalendarButton(previous) {
  if (previous?.isConnected || !previous?.closest('.day')) return null;
  const id = previous.closest('.shift')?.querySelector('.edit').dataset.shiftId;
  const date = previous.closest('.day').querySelector('.add').dataset.addDate;
  const calendar = $('calendar');
  return (id && [...calendar.querySelectorAll('.edit')].find(button => button.dataset.shiftId === id))
    || calendar.querySelector(`[data-add-date="${date}"]`);
}

function selectWeek(week) {
  const previous = Number($('calendar').dataset.week);
  selectedWeek = week;
  $('calendar').dataset.week = week;
  $('week1Btn').setAttribute('aria-pressed', week === 1);
  $('week2Btn').setAttribute('aria-pressed', week === 2);
  if (previous && previous !== week) animateWeek(week, previous);
}

$('week1Btn').onclick = () => selectWeek(1);
$('week2Btn').onclick = () => selectWeek(2);
$('addToday').onclick = () => {
  const date = today();
  showPeriod(date);
  openShift(date);
};
