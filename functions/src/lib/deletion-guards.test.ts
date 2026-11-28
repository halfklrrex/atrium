import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Structural guards for the deletion engine (GDPR-2 G2): every Firestore access goes through `db()`
 * (the named database), the trigger names the database and ignores the event payload, and the
 * pure files stay pure. These read the source text, like `scripts/database-id.test.mjs`.
 */

const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(join(src, path), 'utf8');

const NEW_FILES = [
  'lib/account-deletion.ts',
  'lib/deletion-jobs.ts',
  'lib/admin-deletion.ts',
  'lib/deletion-safety-net.ts',
  'triggers/onDeletionJobWritten.ts',
  'scheduled/purgeOldNotifications.ts',
];

/** The text of the call whose opening parenthesis is at `open`. */
function callArguments(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1;
    else if (source[i] === ')' && --depth === 0) return source.slice(open + 1, i);
  }
  return source.slice(open + 1);
}

describe('every Firestore access goes through db()', () => {
  it.each(NEW_FILES)('%s creates no Firestore client of its own', (file) => {
    const source = read(file);
    expect(source).not.toMatch(/\bgetFirestore\(/);
    expect(source).not.toMatch(/\bnew Firestore\(/);
    expect(source).not.toMatch(/\binitializeFirestore\(/);
    expect(source).not.toMatch(/\bfirestore\(\)/);
    expect(source).not.toMatch(/\binitializeApp\(/);
  });

  it('the Admin adapters take the Firestore handle as an argument', () => {
    const source = read('lib/admin-deletion.ts');
    const factories = [...source.matchAll(/export function (admin\w+)\(([^)]*)\)/g)];
    expect(factories.map((m) => m[1])).toEqual(
      expect.arrayContaining([
        'adminDeletionStore',
        'adminDeletionJobReader',
        'adminSafetyNetStore',
      ]),
    );
    for (const [, name, args] of factories) {
      expect(args, name).toMatch(/firestore: Firestore/);
    }
    expect(source).not.toMatch(/from '\.\/admin'/);
  });

  it('every caller builds the adapter from db()', () => {
    expect(read('triggers/onDeletionJobWritten.ts')).toContain('adminDeletionStore(db())');
    expect(read('scheduled/purgeOldNotifications.ts')).toContain('adminSafetyNetStore(db())');
    const bootstrap = read('callable/bootstrapUser.ts');
    expect(bootstrap).toContain('const firestore = db();');
    expect(bootstrap).toContain('adminDeletionJobReader(firestore)');
  });

  it('the pure files import no Admin SDK', () => {
    for (const file of [
      'lib/account-deletion.ts',
      'lib/deletion-jobs.ts',
      'lib/deletion-safety-net.ts',
    ]) {
      expect(read(file), file).not.toMatch(/from 'firebase-admin/);
    }
  });
});

describe('the trigger', () => {
  const trigger = read('triggers/onDeletionJobWritten.ts');

  it('names the database', () => {
    const calls = [...trigger.matchAll(/\bonDocument(?:Created|Updated|Deleted|Written)\(/g)];
    expect(calls).toHaveLength(1);
    const args = callArguments(trigger, (calls[0]?.index ?? 0) + (calls[0]?.[0].length ?? 0) - 1);
    expect(args).toContain('database: FIRESTORE_DATABASE_ID');
    expect(args).toContain("document: 'deletionJobs/{jobId}'");
    expect(trigger).toMatch(/import \{ FIRESTORE_DATABASE_ID \} from '@atrium\/shared'/);
  });

  it('reads the job from the database, never from the event payload', () => {
    expect(trigger).not.toMatch(/event\.data/);
    expect(trigger).not.toMatch(/\.before\b|\.after\b/);
    expect(trigger).toContain('event.params.jobId');
  });

  it('keeps the memory and CPU modest like the other triggers', () => {
    expect(trigger).toContain("memory: '512MiB'");
    expect(trigger).not.toMatch(/\bcpu:/);
    expect(trigger).not.toMatch(/\bconcurrency:/);
  });

  it('is exported from the functions index', () => {
    expect(read('index.ts')).toContain(
      "export { onDeletionJobWritten } from './triggers/onDeletionJobWritten';",
    );
  });
});

describe('the bootstrap guard', () => {
  it('runs before the bootstrap transaction', () => {
    const source = read('callable/bootstrapUser.ts');
    const guard = source.indexOf('assertAccountNotDeleting(');
    const transaction = source.indexOf('runTransaction(');
    expect(guard).toBeGreaterThan(0);
    expect(transaction).toBeGreaterThan(guard);
  });
});

describe('logs carry no names or emails', () => {
  it('no logger call in the engine mentions an email or a name', () => {
    for (const file of [
      'lib/deletion-jobs.ts',
      'lib/deletion-safety-net.ts',
      'triggers/onDeletionJobWritten.ts',
    ]) {
      const source = read(file);
      for (const match of source.matchAll(/\blogger\.(?:info|error|warn)\(/g)) {
        const args = callArguments(source, (match.index ?? 0) + match[0].length - 1);
        expect(args, `${file}: ${args}`).not.toMatch(
          /email|displayName|photo|authorName|actorName/i,
        );
      }
    }
  });

  it('errors are reduced to a code, never a message', () => {
    const source = read('lib/deletion-jobs.ts');
    expect(source).not.toMatch(/error\.message|\.stack/);
    expect(read('lib/deletion-safety-net.ts')).not.toMatch(/error\.message|\.stack/);
  });
});
