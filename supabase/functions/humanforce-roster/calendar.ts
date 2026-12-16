import ICAL from 'npm:ical.js@2.2.1';
import { Temporal } from 'npm:@js-temporal/polyfill@0.5.1';

const trackerZone = 'Australia/Melbourne';

function localTime(time: ICAL.Time, tzid?: string) {
  if (time.isDate) throw new Error('All-day event');
  if (time.zone !== ICAL.Timezone.localTimezone) {
    return Temporal.Instant.fromEpochMilliseconds(time.toJSDate().getTime()).toZonedDateTimeISO(trackerZone);
  }
  return Temporal.PlainDateTime.from(time.toString()).toZonedDateTime(tzid || trackerZone).withTimeZone(trackerZone);
}

export async function parseRoster(source: string) {
  const calendar = new ICAL.Component(ICAL.parse(source.replace(/^\uFEFF/, '')));
  if (calendar.name !== 'vcalendar') throw new Error('Expected one calendar');

  const events = new Map<string, ICAL.Event>();
  let skipped = 0;
  for (const component of calendar.getAllSubcomponents('vevent')) {
    const event = new ICAL.Event(component);
    if (!event.uid || event.isRecurring() || event.isRecurrenceException()) {
      skipped++;
      continue;
    }
    const previous = events.get(event.uid);
    if (!previous || event.sequence >= previous.sequence) events.set(event.uid, event);
  }

  const entries: { id: string; date: string; start: string; end: string }[] = [];
  for (const event of events.values()) {
    if (event.component.getFirstPropertyValue('status') === 'CANCELLED') continue;
    try {
      const startZone = event.component.getFirstProperty('dtstart')?.getParameter('tzid');
      const endProperty = event.component.getFirstProperty('dtend');
      const endZone = endProperty ? endProperty.getParameter('tzid') : startZone;
      const from = localTime(event.startDate, typeof startZone === 'string' ? startZone : undefined);
      const to = localTime(event.endDate, typeof endZone === 'string' ? endZone : undefined);
      const date = from.toPlainDate();
      const endDate = to.toPlainDate();
      const start = from.toPlainTime().toString({ smallestUnit: 'minute' });
      const end = to.toPlainTime().toString({ smallestUnit: 'minute' });
      const expectedEndDate = end < start ? date.add({ days: 1 }) : date;
      if (to.epochMilliseconds <= from.epochMilliseconds || start === end || !endDate.equals(expectedEndDate)) {
        throw new Error('Shift cannot be represented in Fortnight');
      }
      const uid = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(event.uid));
      const id = `humanforce:${Array.from(new Uint8Array(uid), (n) => n.toString(16).padStart(2, '0')).join('')}`;
      entries.push({ id, date: date.toString(), start, end });
    } catch {
      skipped++;
    }
  }
  return { entries, skipped };
}
