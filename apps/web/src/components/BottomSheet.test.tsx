import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BottomSheet, SheetClose, SheetRow } from './BottomSheet';

describe('BottomSheet', () => {
  it('renders a named modal dialog in a portal and locks the page', () => {
    const { unmount } = render(
      <BottomSheet label="Board options" onClose={() => {}}>
        <SheetRow title="Invite people" detail="3" onClick={() => {}} />
      </BottomSheet>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Board options' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.body.contains(dialog)).toBe(true);
    expect(document.documentElement.hasAttribute('data-scroll-locked')).toBe(true);
    unmount();
    expect(document.documentElement.hasAttribute('data-scroll-locked')).toBe(false);
  });

  it('closes on Escape and on a tap on the backdrop, but not on a tap inside', () => {
    const onClose = vi.fn();
    render(
      <BottomSheet label="Sheet" onClose={onClose}>
        <SheetRow title="Row" onClick={() => {}} />
      </BottomSheet>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Row' }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('bottom-sheet-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('moves focus into the sheet and gives it back on close', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const { unmount } = render(
      <BottomSheet label="Sheet" onClose={() => {}}>
        <SheetClose onClick={() => {}} />
      </BottomSheet>,
    );
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('keeps Tab inside the sheet', () => {
    render(
      <BottomSheet label="Sheet" onClose={() => {}}>
        <SheetRow title="First" onClick={() => {}} />
        <SheetRow title="Last" onClick={() => {}} />
      </BottomSheet>,
    );
    const first = screen.getByRole('button', { name: 'First' });
    const last = screen.getByRole('button', { name: 'Last' });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('SheetRow runs its action and SheetClose is a full Close button', () => {
    const run = vi.fn();
    const close = vi.fn();
    render(
      <BottomSheet label="Sheet" title="Export" onClose={() => {}}>
        <SheetRow title="CSV" onClick={run} />
        <SheetClose onClick={close} />
      </BottomSheet>,
    );
    expect(screen.getByRole('heading', { name: 'Export' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
