import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  archived: vi.fn(),
  handle: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock('firebase-functions/v2/firestore', () => ({
  // `onDocumentCreated(options, handler)` returns the handler so the test can call it.
  onDocumentCreated: (_options: unknown, handler: unknown) => handler,
}));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), error: vi.fn() }));
vi.mock('firebase-admin/firestore', () => ({ FieldValue: { serverTimestamp: () => 'ts' } }));
vi.mock('../lib/admin', () => ({ db: () => ({}) }));
vi.mock('../lib/admin-automations', () => ({ adminAutomationStore: () => ({}) }));
vi.mock('../lib/admin-notifications', () => ({ adminNotificationStore: () => ({}) }));
vi.mock('../lib/assert-workspace-active', () => ({ isBoardWorkspaceArchived: mocks.archived }));
vi.mock('../lib/automations/run', () => ({ handleActivityEvent: mocks.handle }));
vi.mock('../webhooks/admin-store', () => ({ adminWebhookStore: () => ({}) }));
vi.mock('../webhooks/enqueue', () => ({ enqueueWebhooks: mocks.enqueue }));
vi.mock('../webhooks/flag', () => ({ webhooksEnabled: () => true }));

import { onActivityCreated } from './onActivityCreated';

const handler = onActivityCreated as unknown as (event: unknown) => Promise<void>;

const event = {
  params: { boardId: 'b1', activityId: 'a1' },
  data: { data: () => ({ kind: 'item_created', actorId: 'u1', itemId: 'i1', itemName: 'Plan' }) },
};

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.handle.mockResolvedValue([]);
  mocks.enqueue.mockResolvedValue(undefined);
});

describe('onActivityCreated and archived workspaces (WS-archive-1)', () => {
  it('queues no webhook and runs no recipe for an archived workspace', async () => {
    mocks.archived.mockResolvedValue(true);
    await handler(event);
    expect(mocks.archived).toHaveBeenCalledWith('b1');
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.handle).not.toHaveBeenCalled();
  });

  it('works as before for an active workspace', async () => {
    mocks.archived.mockResolvedValue(false);
    await handler(event);
    expect(mocks.enqueue).toHaveBeenCalledTimes(1);
    expect(mocks.handle).toHaveBeenCalledTimes(1);
  });
});
