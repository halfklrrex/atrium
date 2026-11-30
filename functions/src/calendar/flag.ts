/**
 * The kill switch of the calendar subscription feeds (CAL-1 D7): `CALENDAR_FEEDS_ENABLED=true` in
 * `functions/.env.atrium-board` switches them on. While it is anything else the callable answers
 * `failed-precondition` and the feed route answers `503`. Read on every call, never cached.
 */
export const calendarFeedsEnabled = (): boolean => process.env.CALENDAR_FEEDS_ENABLED === 'true';
