import type { DeleteAccountPlanResult } from '@atrium/shared';
import { describe, expect, it } from 'vitest';
import {
  allChosen,
  keepValidChoices,
  memberLabel,
  summarize,
  toDecisions,
  transferCandidates,
} from './deletion-model';

const m = (uid: string, name: string | null, role: 'admin' | 'member', email: string | null) => ({
  uid,
  displayName: name,
  email,
  role,
});

const plan: DeleteAccountPlanResult = {
  ownedShared: [
    {
      workspaceId: 'a',
      name: 'Family',
      icon: 'F',
      color: '#579bfc',
      boardCount: 2,
      otherMembers: [
        m('u2', 'Sam Rivera', 'member', 'sam@example.com'),
        m('u1', 'Kim Lee', 'admin', 'kim@example.com'),
      ],
    },
    {
      workspaceId: 'b',
      name: 'Book club',
      icon: 'B',
      color: '#579bfc',
      boardCount: 1,
      otherMembers: [],
    },
  ],
  ownedSolo: [{ workspaceId: 'c', name: 'Personal' }],
  memberOfCount: 1,
  isLastSiteAdmin: false,
};

describe('deletion model', () => {
  it('orders candidates admins first, then by name', () => {
    expect(transferCandidates(plan.ownedShared[0]!).map((c) => c.uid)).toEqual(['u1', 'u2']);
  });

  it('labels members with whatever they have', () => {
    expect(memberLabel(m('u', 'Sam', 'member', 's@example.com'))).toBe('Sam (s@example.com)');
    expect(memberLabel(m('u', null, 'member', 's@example.com'))).toBe('s@example.com');
    expect(memberLabel(m('u', 'Sam', 'member', null))).toBe('Sam');
    expect(memberLabel(m('u', null, 'member', null))).toBe('Member');
  });

  it('needs a choice for every shared workspace, and builds exactly those decisions', () => {
    expect(allChosen(plan, {})).toBe(false);
    const choices = {
      a: { action: 'transfer', newOwnerUid: 'u1' },
      b: { action: 'delete' },
    } as const;
    expect(allChosen(plan, choices)).toBe(true);
    expect(toDecisions(plan, choices)).toEqual([
      { workspaceId: 'a', action: 'transfer', newOwnerUid: 'u1' },
      { workspaceId: 'b', action: 'delete' },
    ]);
    expect(toDecisions(plan, { a: choices.a })).toEqual([
      { workspaceId: 'a', action: 'transfer', newOwnerUid: 'u1' },
    ]);
  });

  it('keeps a choice only where it is still valid', () => {
    const reloaded: DeleteAccountPlanResult = {
      ...plan,
      ownedShared: [
        { ...plan.ownedShared[0]!, otherMembers: [m('u2', 'Sam', 'member', null)] },
        plan.ownedShared[1]!,
      ],
    };
    expect(
      keepValidChoices(reloaded, {
        a: { action: 'transfer', newOwnerUid: 'u1' },
        b: { action: 'delete' },
        gone: { action: 'delete' },
      }),
    ).toEqual({ a: null, b: { action: 'delete' } });
    expect(keepValidChoices(reloaded, { a: { action: 'transfer', newOwnerUid: 'u2' } }).a).toEqual({
      action: 'transfer',
      newOwnerUid: 'u2',
    });
  });

  it('summarizes given, deleted and left workspaces', () => {
    expect(
      summarize(plan, { a: { action: 'transfer', newOwnerUid: 'u1' }, b: { action: 'delete' } }),
    ).toBe(
      "Family will be given to the new owner you chose. Book club and Personal will be deleted for everyone in it. You'll leave 1 other workspace.",
    );
    expect(summarize({ ...plan, ownedShared: [], ownedSolo: [], memberOfCount: 0 }, {})).toBe('');
  });
});
