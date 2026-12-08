import { describe, expect, it } from 'vitest';
import { docForEditing, editedTitle, isEdited } from './post-edit';

const at = (ms: number) => ({ toMillis: () => ms });

describe('post-edit helpers', () => {
  it('opens the stored rich doc as it is', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph' }] };
    expect(docForEditing({ content: 'x', contentDoc: doc })).toBe(doc);
  });

  it('builds one paragraph per line for a plain post', () => {
    expect(docForEditing({ content: 'One\n\nTwo @Sam Lee' })).toEqual({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'One' }] },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Two @Sam Lee' }] },
      ],
    });
  });

  it('is edited only when updatedAt is later than createdAt', () => {
    expect(isEdited({ content: '', createdAt: at(1), updatedAt: at(1) })).toBe(false);
    expect(isEdited({ content: '', createdAt: at(1), updatedAt: at(2) })).toBe(true);
    // A pending server timestamp reads as null: not edited yet.
    expect(isEdited({ content: '', createdAt: at(1), updatedAt: null })).toBe(false);
    expect(isEdited({ content: '' })).toBe(false);
  });

  it('names the edit time in the tooltip', () => {
    const title = editedTitle(at(Date.UTC(2026, 11, 8, 12, 0)), 'en-US');
    expect(title).toMatch(/^Edited Dec 8, 2026/);
    expect(editedTitle(null)).toBe('Edited');
  });
});
