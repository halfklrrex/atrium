import { columnRegistry, type DateValue, type PeopleValue } from '@atrium/shared';
import { formatDay } from '../../columns/format';
import type { ItemDoc } from '../../data';
import type { ColumnView } from './table-model';

/** Separator between the people and date parts of the phone row's second line. */
export const PHONE_META_SEPARATOR = ' · ';

/** The first column of a type, in the order the view shows them. */
export function firstColumnOfType(
  columns: readonly ColumnView[],
  type: string,
): ColumnView | undefined {
  return columns.find((c) => c.def.type === type);
}

function parsed<T>(item: ItemDoc, column: ColumnView | undefined): T | null {
  if (!column) return null;
  const raw = item.values[column.def.id];
  if (raw === null || raw === undefined) return null;
  const result = columnRegistry.parseValue(column.def.type, raw);
  return result.success ? (result.data as T) : null;
}

/**
 * The small second line of a phone row: the first People column (first name, "+N" for more), then
 * the first Date column, joined by " · ". An empty part is left out; no parts gives an empty string.
 */
export function phoneMetaLine(
  item: ItemDoc,
  columns: readonly ColumnView[],
  names: { person: (uid: string) => string; team: (id: string) => string },
  now: Date = new Date(),
): string {
  const parts: string[] = [];
  const people = parsed<PeopleValue>(item, firstColumnOfType(columns, 'people'))?.personsAndTeams;
  if (people && people.length > 0) {
    const [first, ...rest] = people;
    const name = first!.kind === 'team' ? names.team(first!.id) : names.person(first!.id);
    parts.push(rest.length > 0 ? `${name} +${rest.length}` : name);
  }
  const date = parsed<DateValue>(item, firstColumnOfType(columns, 'date'));
  if (date?.date) parts.push(formatDay(date.date, now));
  return parts.join(PHONE_META_SEPARATOR);
}
