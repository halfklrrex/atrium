import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Popover } from './Popover';

const realMatchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = realMatchMedia;
});

function phone(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

function Demo({ onClose = () => {} }: { onClose?: () => void }) {
  return (
    <Popover
      open
      onClose={onClose}
      label="Group board items"
      sheetOnPhone
      trigger={<button>Group by</button>}
    >
      <p>Panel</p>
    </Popover>
  );
}

describe('Popover sheetOnPhone', () => {
  it('opens as a bottom sheet on a phone and closes from the backdrop', () => {
    phone(true);
    const onClose = vi.fn();
    render(<Demo onClose={onClose} />);
    expect(screen.getByTestId('bottom-sheet-backdrop')).toBeTruthy();
    fireEvent.click(screen.getByTestId('bottom-sheet-backdrop'));
    expect(onClose).toHaveBeenCalled();
  });

  it('stays an anchored popover on wider screens', () => {
    phone(false);
    render(<Demo />);
    expect(screen.queryByTestId('bottom-sheet-backdrop')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Group board items' })).toBeTruthy();
  });
});
