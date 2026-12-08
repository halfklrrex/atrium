import { describe, expect, it } from 'vitest';
import type { ColumnView } from '../board-table/table-model';
import {
  showMoreColumnsLabel,
  splitPhoneFields,
  subitemsDoneLabel,
  subitemsRowLabel,
  subitemsSectionLabel,
} from './phone-item';

const col = (id: string, type: string) =>
  ({ def: { id, type, title: id } }) as unknown as ColumnView;

describe('splitPhoneFields', () => {
  it('puts status, people and date first, in that order, and the rest behind', () => {
    const columns = [
      col('notes', 'long_text'),
      col('due', 'date'),
      col('who', 'people'),
      col('st', 'status'),
      col('n', 'number'),
    ];
    const { primary, rest } = splitPhoneFields(columns);
    expect(primary.map((c) => c.def.id)).toEqual(['due', 'who', 'st']);
    expect(rest.map((c) => c.def.id)).toEqual(['notes', 'n']);
  });

  it('caps the key columns at three', () => {
    const columns = [
      col('a', 'status'),
      col('b', 'people'),
      col('c', 'date'),
      col('d', 'dropdown'),
    ];
    const { primary, rest } = splitPhoneFields(columns);
    expect(primary).toHaveLength(3);
    expect(rest.map((c) => c.def.id)).toEqual(['d']);
  });

  it('falls back to the first three columns without any key column', () => {
    const columns = [col('a', 'text'), col('b', 'number'), col('c', 'text'), col('d', 'text')];
    const { primary, rest } = splitPhoneFields(columns);
    expect(primary.map((c) => c.def.id)).toEqual(['a', 'b', 'c']);
    expect(rest.map((c) => c.def.id)).toEqual(['d']);
  });

  it('handles no columns', () => {
    expect(splitPhoneFields([])).toEqual({ primary: [], rest: [] });
  });
});

describe('phone labels', () => {
  it('words the show-more row', () => {
    expect(showMoreColumnsLabel(1)).toBe('Show 1 more column');
    expect(showMoreColumnsLabel(5)).toBe('Show 5 more columns');
  });
  it('words the subitems row', () => {
    expect(subitemsRowLabel(0)).toBe('No subitems');
    expect(subitemsRowLabel(1)).toBe('1 subitem');
    expect(subitemsRowLabel(3)).toBe('3 subitems');
  });
  it('words the tablet and desktop Subitems toggle', () => {
    expect(subitemsSectionLabel(0)).toBe('No subitems');
    expect(subitemsSectionLabel(1)).toBe('Subitems (1)');
    expect(subitemsSectionLabel(3)).toBe('Subitems (3)');
  });
  it('words the done count', () => {
    expect(subitemsDoneLabel(3, 1)).toBe('1 done');
    expect(subitemsDoneLabel(3, null)).toBeNull();
    expect(subitemsDoneLabel(0, 0)).toBeNull();
  });
});
