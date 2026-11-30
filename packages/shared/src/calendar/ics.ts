/**
 * CAL-1: a pure RFC 5545 (iCalendar) writer for the calendar subscription feeds. No dependency, no
 * Firebase. CRLF line ends, lines folded at 75 octets, text values escaped.
 */

export const ICS_PRODID = '-//Atrium//Calendar feed//EN';
export const ICS_LINE_LIMIT_OCTETS = 75;

/** One event's time. `date` events are all-day (exclusive end); `utc` events use UTC milliseconds. */
export type IcsEventTime =
  | { kind: 'date'; start: string; endExclusive: string }
  | { kind: 'utc'; startMs: number; endMs: number };

export interface IcsEvent {
  uid: string;
  summary: string;
  description?: string;
  url?: string;
  /** DTSTAMP; also LAST-MODIFIED unless `lastModifiedMs` is set. */
  stampMs: number;
  lastModifiedMs?: number;
  time: IcsEventTime;
}

export interface IcsCalendar {
  name: string;
  events: readonly IcsEvent[];
}

/** UTF-8 length of one code point. */
function utf8Octets(codePoint: number): number {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  if (codePoint < 0x10000) return 3;
  return 4;
}

/** Escapes a TEXT value: backslash, semicolon, comma and line breaks (CRLF, CR and LF become `\n`). */
export function escapeIcsText(value: string): string {
  return (
    value
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r\n|\r|\n/g, '\\n')
      // Other control characters are not allowed in a content line.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
  );
}

/**
 * Folds one content line (without its line break) so that no physical line is longer than 75
 * octets. Continuation lines start with one space, which counts toward the 75. A multi-byte
 * character is never split. Returns the physical lines (no CRLF).
 */
export function foldIcsLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const bytes = utf8Octets(ch.codePointAt(0) ?? 0);
    if (size + bytes > ICS_LINE_LIMIT_OCTETS) {
      out.push(current);
      current = ' ';
      size = 1;
    }
    current += ch;
    size += bytes;
  }
  out.push(current);
  return out;
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** `YYYYMMDDTHHMMSSZ` for a UTC instant. */
export function formatIcsUtc(ms: number): string {
  const d = new Date(ms);
  return (
    `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

/** `YYYYMMDD` from `YYYY-MM-DD`. */
export function formatIcsDate(date: string): string {
  return date.replace(/-/g, '');
}

const noBreaks = (s: string): string => s.replace(/[\r\n]+/g, '');

function eventLines(event: IcsEvent): string[] {
  const lines = [
    'BEGIN:VEVENT',
    `UID:${noBreaks(event.uid)}`,
    `DTSTAMP:${formatIcsUtc(event.stampMs)}`,
  ];
  if (event.time.kind === 'date') {
    lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(event.time.start)}`);
    lines.push(`DTEND;VALUE=DATE:${formatIcsDate(event.time.endExclusive)}`);
  } else {
    lines.push(`DTSTART:${formatIcsUtc(event.time.startMs)}`);
    lines.push(`DTEND:${formatIcsUtc(event.time.endMs)}`);
  }
  lines.push(`SUMMARY:${escapeIcsText(event.summary)}`);
  if (event.description) lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
  if (event.url) lines.push(`URL:${noBreaks(event.url)}`);
  lines.push(`LAST-MODIFIED:${formatIcsUtc(event.lastModifiedMs ?? event.stampMs)}`);
  lines.push('END:VEVENT');
  return lines;
}

/**
 * The whole `text/calendar` body. Timed events are written in UTC (`...Z`), so the file needs no
 * VTIMEZONE; the conversion from the person's wall clock happens in `events.ts`.
 */
export function buildIcsCalendar(calendar: IcsCalendar): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${ICS_PRODID}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendar.name)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    ...calendar.events.flatMap(eventLines),
    'END:VCALENDAR',
  ];
  return lines.flatMap(foldIcsLine).join('\r\n') + '\r\n';
}
