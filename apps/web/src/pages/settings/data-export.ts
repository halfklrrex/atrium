import type { PersonalDataExport } from '@atrium/shared';

/** `atrium-my-data-YYYY-MM-DD.json`, with the date in the person's own time zone. */
export function exportFileName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `atrium-my-data-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

/** Hands the file to the browser: a Blob and a temporary link (on iPhone Safari this opens the share sheet). */
export function downloadJson(data: PersonalDataExport, fileName: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before the URL goes away.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** "5 minutes", "1 minute 30 seconds", "45 seconds": the wait the server asks for, in words. */
export function describeWait(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (minutes === 0) return unit(rest, 'second');
  return rest === 0
    ? unit(minutes, 'minute')
    : `${unit(minutes, 'minute')} ${unit(rest, 'second')}`;
}

/** Exact text for a failed export: the wait time for `export-too-soon`, the server's words otherwise. */
export function describeExportError(error: unknown): string {
  const details = (error as { details?: { reason?: unknown; retryAfter?: unknown } } | null)
    ?.details;
  if (details?.reason === 'export-too-soon' && typeof details.retryAfter === 'number') {
    return `You downloaded your data a moment ago. Try again in ${describeWait(details.retryAfter)}.`;
  }
  if (details?.reason === 'export-too-large') {
    return 'Your data is too large to download in one file. Send a Complaint or data request from Send feedback instead.';
  }
  const message = (error as { message?: unknown } | null)?.message;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'functions/unavailable' || code === 'functions/deadline-exceeded') {
    return 'You appear to be offline, or the file took too long. Try again in a moment.';
  }
  if (
    (code === 'functions/permission-denied' || code === 'permission-denied') &&
    typeof message === 'string' &&
    message
  ) {
    return message;
  }
  return 'Could not prepare your file. Try again in a moment.';
}
