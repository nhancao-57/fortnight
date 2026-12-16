'use strict';

function renderCalendar(drafts) {
  const host = $('calendar');
  const currentDate = today();
  const roster = trackerAccount?.roster;
  $('rosterStatus').hidden = !roster?.url;
  $('rosterStatus').textContent = roster?.message ?? '';
  $('addToday').hidden = currentDate < start || currentDate > add(start, 13);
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
      day.append(top);
      if (d === currentDate) {
        day.setAttribute('aria-current', 'date');
        day.append(node('span', 'day-today', 'Today'));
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
          edit.type = 'button';
          edit.title = x.draft ? 'Review draft' : 'Edit shift';
          edit.append(
            node('span', 'shift-job', label),
            node('span', 'shift-details', changed ? `${details} · Roster changed` : details)
          );
          edit.setAttribute(
            'aria-label',
            `${x.draft ? 'Review' : 'Edit'} ${label} on ${d}, ${details}${changed ? ', roster changed' : ''}`
          );
          edit.onclick = () => openShift(d, x);
          const del = node('button', '', '×');
          del.type = 'button';
          del.title = x.draft ? 'Remove draft' : 'Remove shift';
          del.setAttribute('aria-label', x.draft ? `Remove Humanforce draft on ${d}, ${details}` : `Remove shift on ${d}`);
          del.onclick = () => removeShift(x.id, x.draft);
          chip.append(edit, del);
          wrap.append(chip);
        }
        day.append(wrap);
        const paid = worked.filter((x) => x.date === d);
        if (paid.length) {
          const hoursByJob = new Map();
          for (const shift of paid) {
            hoursByJob.set(shift.jobId, (hoursByJob.get(shift.jobId) ?? 0) + shift.hours);
          }
          const total = sum([...hoursByJob], ([id, hours]) => round(round(hours) * rate(d, jobFor(id))));
          weeklyPay += total;
          day.append(node('div', 'day-total', `${hrs(sum(paid, (x) => x.hours))} · ${money(total)}`));
        }
      }
      const btn = node('button', 'add', '+ Add shift');
      btn.type = 'button';
      btn.disabled = !isDate(d);
      btn.setAttribute('aria-label', 'Add shift on ' + d);
      btn.onclick = () => openShift(d);
      day.append(btn);
      grid.append(day);
    }
    const summary = [`${hrs(sum(worked, (x) => x.hours))} paid`];
    if (payable.length > worked.length) summary.push(`${hrs(sum(payable, (x) => x.hours))} projected`);
    summary.push(money(weeklyPay));
    header.append(
      node('strong', '', `Week ${w + 1} · ${dates}`),
      node('span', '', summary.join(' · '))
    );
    week.append(header, grid);
    host.append(week);
  }
  selectWeek(selectedWeek);
  renderShiftReminder(drafts);
}

function selectWeek(week) {
  selectedWeek = week;
  $('calendar').dataset.week = week;
  $('week1Btn').setAttribute('aria-pressed', week === 1);
  $('week2Btn').setAttribute('aria-pressed', week === 2);
}

$('week1Btn').onclick = () => selectWeek(1);
$('week2Btn').onclick = () => selectWeek(2);
$('addToday').onclick = () => {
  const date = today();
  showPeriod(date);
  openShift(date);
};
