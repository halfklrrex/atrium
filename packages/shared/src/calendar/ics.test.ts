import { describe, expect, it } from 'vitest';
import { buildIcsCalendar, escapeIcsText, foldIcsLine, formatIcsUtc, type IcsEvent } from './ics';

/** A tiny RFC 5545 reader for the tests: unfold, split, unescape. No dependency. */
interface ParsedProp {
  name: string;
  params: string;
  value: string;
}
function unescapeText(v: string): string {
  return v.replace(/\\([\\;,nN])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}
function parseIcs(text: string): { props: ParsedProp[]; physical: string[] } {
  const physical = text.split('\r\n');
  expect(physical.at(-1)).toBe('');
  physical.pop();
  const logical: string[] = [];
  for (const line of physical) {
    if (line.startsWith(' ') && logical.length > 0) logical[logical.length - 1] += line.slice(1);
    else logical.push(line);
  }
  const props = logical.map((line) => {
    const colon = line.indexOf(':');
    const head = line.slice(0, colon);
    const semi = head.indexOf(';');
    return {
      name: semi < 0 ? head : head.slice(0, semi),
      params: semi < 0 ? '' : head.slice(semi + 1),
      value: line.slice(colon + 1),
    };
  });
  return { props, physical };
}

// Independent UTF-8 length: percent-encode, then count each %XX as one octet.
const octets = (s: string): number => encodeURIComponent(s).replace(/%[0-9A-F]{2}/g, '.').length;

const timed: IcsEvent = {
  uid: 'itemA-col1@atrium-workboards.web.app',
  summary: 'Plan the trip',
  description: 'Group: Trips\nStatus: Working on it',
  url: 'https://atrium-workboards.web.app/boards/b1/items/itemA',
  stampMs: Date.UTC(2026, 10, 20, 8, 30, 0),
  time: {
    kind: 'utc',
    startMs: Date.UTC(2026, 11, 3, 9, 0, 0),
    endMs: Date.UTC(2026, 11, 3, 9, 30, 0),
  },
};
const allDay: IcsEvent = {
  uid: 'itemB-col2@atrium-workboards.web.app',
  summary: 'Garden day',
  stampMs: Date.UTC(2026, 10, 21, 10, 0, 0),
  lastModifiedMs: Date.UTC(2026, 10, 22, 11, 0, 0),
  time: { kind: 'date', start: '2026-12-31', endExclusive: '2027-01-02' },
};

describe('escapeIcsText', () => {
  it('escapes backslash, semicolon, comma and every kind of line break', () => {
    expect(escapeIcsText('a\\b;c,d')).toBe('a\\\\b\\;c\\,d');
    expect(escapeIcsText('one\ntwo\r\nthree\rfour')).toBe('one\\ntwo\\nthree\\nfour');
  });
  it('escapes the backslash first so later escapes are not doubled', () => {
    expect(escapeIcsText('\\;')).toBe('\\\\\\;');
  });
  it('drops control characters but keeps tabs and unicode', () => {
    expect(escapeIcsText('a\u0000b\u0007c\td é 😀')).toBe('abc\td é 😀');
  });
});

describe('foldIcsLine', () => {
  it('leaves a line of exactly 75 octets alone and folds at 76', () => {
    expect(foldIcsLine('a'.repeat(75))).toEqual(['a'.repeat(75)]);
    const folded = foldIcsLine('a'.repeat(76));
    expect(folded).toEqual(['a'.repeat(75), ' a']);
  });
  it('makes continuation lines of at most 75 octets including the leading space', () => {
    const folded = foldIcsLine('b'.repeat(200));
    expect(folded.map(octets)).toEqual([75, 75, 52]);
    expect(folded.slice(1).every((l) => l.startsWith(' '))).toBe(true);
    expect(folded.join('\r\n').replace(/\r\n /g, '')).toBe('b'.repeat(200));
  });
  it('never splits a multi-byte character (emoji, accents, CJK)', () => {
    const line = `SUMMARY:${'😀'.repeat(40)}${'é'.repeat(40)}${'日本'.repeat(30)}`;
    const folded = foldIcsLine(line);
    for (const physical of folded) {
      expect(octets(physical)).toBeLessThanOrEqual(75);
      expect(physical).not.toContain('�');
    }
    expect(folded.join('').replace(/ /g, '')).toBe(line.replace(/ /g, ''));
    // An emoji (4 octets) that would straddle the 75 limit moves whole to the next line.
    const edge = foldIcsLine('x'.repeat(73) + '😀');
    expect(edge).toEqual(['x'.repeat(73), ' 😀']);
  });
});

describe('buildIcsCalendar', () => {
  it('matches the golden file', () => {
    const out = buildIcsCalendar({ name: 'My work, Atrium', events: [timed, allDay] });
    const golden = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Atrium//Calendar feed//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'X-WR-CALNAME:My work\\, Atrium',
      'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
      'X-PUBLISHED-TTL:PT1H',
      'BEGIN:VEVENT',
      'UID:itemA-col1@atrium-workboards.web.app',
      'DTSTAMP:20261120T083000Z',
      'DTSTART:20261203T090000Z',
      'DTEND:20261203T093000Z',
      'SUMMARY:Plan the trip',
      'DESCRIPTION:Group: Trips\\nStatus: Working on it',
      'URL:https://atrium-workboards.web.app/boards/b1/items/itemA',
      'LAST-MODIFIED:20261120T083000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:itemB-col2@atrium-workboards.web.app',
      'DTSTAMP:20261121T100000Z',
      'DTSTART;VALUE=DATE:20261231',
      'DTEND;VALUE=DATE:20270102',
      'SUMMARY:Garden day',
      'LAST-MODIFIED:20261122T110000Z',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    expect(out).toBe(golden);
  });

  it('uses CRLF everywhere, with no bare LF or CR', () => {
    const out = buildIcsCalendar({
      name: 'x\ny',
      events: [{ ...timed, summary: 'a\nb\r\nc\rd', url: 'https://example.com/x\ny' }],
    });
    expect(out.endsWith('\r\n')).toBe(true);
    expect(out.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('keeps every physical line within 75 octets, also with emoji in names', () => {
    const out = buildIcsCalendar({
      name: 'Cal',
      events: [
        {
          ...timed,
          summary: `Party ${'🎉'.repeat(50)}, with; \\ everything`,
          description: 'é'.repeat(300),
        },
      ],
    });
    const { physical } = parseIcs(out);
    expect(physical.every((l) => octets(l) <= 75)).toBe(true);
    expect(physical.some((l) => l.startsWith(' '))).toBe(true);
  });

  it('round-trips through a small reader', () => {
    const tricky: IcsEvent = {
      ...timed,
      summary: `Tom & Jerry, "the; end" \\ ${'😀'.repeat(30)}`,
      description: 'line one\nline two, with; punctuation\\',
    };
    const out = buildIcsCalendar({ name: 'Round; trip', events: [tricky, allDay] });
    const { props } = parseIcs(out);
    const get = (name: string, from = 0): ParsedProp | undefined =>
      props.slice(from).find((p) => p.name === name);
    expect(unescapeText(get('X-WR-CALNAME')!.value)).toBe('Round; trip');
    const firstEvent = props.findIndex((p) => p.name === 'BEGIN' && p.value === 'VEVENT');
    expect(unescapeText(get('SUMMARY', firstEvent)!.value)).toBe(tricky.summary);
    expect(unescapeText(get('DESCRIPTION', firstEvent)!.value)).toBe(tricky.description);
    expect(get('UID', firstEvent)!.value).toBe(tricky.uid);
    const begins = props.filter((p) => p.name === 'BEGIN').map((p) => p.value);
    const ends = props.filter((p) => p.name === 'END').map((p) => p.value);
    expect(begins).toEqual(['VCALENDAR', 'VEVENT', 'VEVENT']);
    expect(ends).toEqual(['VEVENT', 'VEVENT', 'VCALENDAR']);
  });

  it('writes an all-day event across the year end with the next day as exclusive end', () => {
    const out = buildIcsCalendar({ name: 'Cal', events: [allDay] });
    expect(out).toContain('DTSTART;VALUE=DATE:20261231\r\n');
    expect(out).toContain('DTEND;VALUE=DATE:20270102\r\n');
  });

  it('writes an empty calendar and skips an absent description or url', () => {
    const empty = buildIcsCalendar({ name: 'Empty', events: [] });
    expect(empty).not.toContain('VEVENT');
    expect(empty.endsWith('END:VCALENDAR\r\n')).toBe(true);
    const bare = buildIcsCalendar({ name: 'x', events: [allDay] });
    expect(bare).not.toContain('DESCRIPTION');
    expect(bare).not.toContain('URL:');
  });
});

describe('formatIcsUtc', () => {
  it('formats edge instants', () => {
    expect(formatIcsUtc(Date.UTC(1999, 11, 31, 23, 59, 59))).toBe('19991231T235959Z');
    expect(formatIcsUtc(Date.UTC(2028, 1, 29, 0, 0, 0))).toBe('20280229T000000Z');
  });
});
