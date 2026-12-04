import { describe, expect, it } from 'vitest';
import type { ColumnDef } from '@atrium/shared';
import type { ItemDoc } from '../../data';
import { phoneMetaLine } from './phone-meta';
import type { ColumnView } from './table-model';

const col = (id: string, type: string): ColumnView => ({
  def: { id, type, title: id } as ColumnDef,
  settings: {},
  width: 140,
});
const columns = [col('s', 'status'), col('p', 'people'), col('p2', 'people'), col('d', 'date')];
const item = (values: Record<string, unknown>) => ({ id: 'i', name: 'Item', values }) as ItemDoc;
const names = {
  person: (uid: string) => (uid === 'u1' ? 'Avery Quinn' : 'Board member'),
  team: () => 'Design team',
};
const now = new Date(2026, 11, 4);

describe('phoneMetaLine', () => {
  it('joins the first person and the date with a dot', () => {
    const line = phoneMetaLine(
      item({
        p: { personsAndTeams: [{ id: 'u1', kind: 'person' }] },
        d: { date: '2026-12-09' },
      }),
      columns,
      names,
      now,
    );
    expect(line).toBe('Avery Quinn · Dec 9');
  });

  it('leaves out what is empty', () => {
    expect(phoneMetaLine(item({ d: { date: '2026-12-09' } }), columns, names, now)).toBe('Dec 9');
    expect(
      phoneMetaLine(
        item({ p: { personsAndTeams: [{ id: 'u1', kind: 'person' }] } }),
        columns,
        names,
        now,
      ),
    ).toBe('Avery Quinn');
    expect(phoneMetaLine(item({}), columns, names, now)).toBe('');
    expect(phoneMetaLine(item({ p: { personsAndTeams: [] } }), columns, names, now)).toBe('');
  });

  it('counts the extra people and names a team', () => {
    expect(
      phoneMetaLine(
        item({
          p: {
            personsAndTeams: [
              { id: 'u1', kind: 'person' },
              { id: 'u2', kind: 'person' },
              { id: 't1', kind: 'team' },
            ],
          },
        }),
        columns,
        names,
        now,
      ),
    ).toBe('Avery Quinn +2');
    expect(
      phoneMetaLine(
        item({ p: { personsAndTeams: [{ id: 't1', kind: 'team' }] } }),
        columns,
        names,
        now,
      ),
    ).toBe('Design team');
  });

  it('only reads the first People column and ignores invalid values', () => {
    expect(
      phoneMetaLine(
        item({ p2: { personsAndTeams: [{ id: 'u1', kind: 'person' }] }, d: 'nope' }),
        columns,
        names,
        now,
      ),
    ).toBe('');
  });

  it('shows no meta without People or Date columns', () => {
    expect(phoneMetaLine(item({ s: { index: 1 } }), [col('s', 'status')], names, now)).toBe('');
  });
});
