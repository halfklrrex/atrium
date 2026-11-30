import type { PersonalDataExport } from '@atrium/shared';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '../../components/AppShell/ui-store';
import { PrivacyTab } from './PrivacyTab';

const mocks = vi.hoisted(() => ({ exportMyData: vi.fn() }));
vi.mock('../../lib/callables', () => ({ privacyCalls: { exportMyData: mocks.exportMyData } }));

const FILE = { format: 'atrium-personal-data', version: 1 } as unknown as PersonalDataExport;

function renderTab() {
  return render(
    <MemoryRouter>
      <PrivacyTab />
    </MemoryRouter>,
  );
}

describe('PrivacyTab', () => {
  let created: Blob[];
  let clicked: Array<{ download: string; href: string }>;

  beforeEach(() => {
    useUiStore.setState({ dialog: null });
    mocks.exportMyData.mockReset();
    created = [];
    clicked = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob);
      return 'blob:atrium-test';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({ download: this.download, href: this.href });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('links to the source code (AGPL section 13)', () => {
    renderTab();
    const link = screen.getByRole('link', { name: 'View on GitHub' });
    expect(link.getAttribute('href')).toMatch(/^https:\/\/github\.com\/.+\/atrium\/tree\//);
  });

  it('links to the public privacy notice', () => {
    renderTab();
    expect(screen.getByRole('link', { name: 'Read the privacy notice' })).toHaveAttribute(
      'href',
      '/privacy',
    );
  });

  it('opens About Atrium', async () => {
    renderTab();
    await userEvent.click(screen.getByRole('button', { name: 'About Atrium' }));
    expect(useUiStore.getState().dialog).toEqual({ type: 'about' });
  });

  it('shows the Download my data button and the Danger zone', () => {
    renderTab();
    expect(screen.getByRole('button', { name: 'Download my data' })).toBeEnabled();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Coming soon/)).toBeNull();
    expect(screen.getByRole('region', { name: 'Danger zone' })).toBeInTheDocument();
  });

  it('opens the Delete my account dialog from the Danger zone', async () => {
    renderTab();
    await userEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    expect(useUiStore.getState().dialog).toEqual({ type: 'deleteAccount' });
  });

  it('prepares the file, then downloads atrium-my-data-YYYY-MM-DD.json', async () => {
    let finish!: (v: PersonalDataExport) => void;
    mocks.exportMyData.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderTab();
    await userEvent.click(screen.getByRole('button', { name: 'Download my data' }));
    expect(screen.getByRole('status')).toHaveTextContent('Preparing your file...');
    expect(screen.getByRole('button', { name: 'Download my data' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(clicked).toEqual([]);

    finish(FILE);
    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(clicked[0]!.download).toMatch(/^atrium-my-data-\d{4}-\d{2}-\d{2}\.json$/);
    expect(clicked[0]!.href).toBe('blob:atrium-test');
    expect(JSON.parse(await created[0]!.text())).toEqual(FILE);
    expect(created[0]!.type).toBe('application/json');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Download my data' })).toBeEnabled();
  });

  it('shows the wait time when the last export was too recent', async () => {
    mocks.exportMyData.mockRejectedValue(
      Object.assign(new Error('x'), {
        code: 'functions/resource-exhausted',
        details: { reason: 'export-too-soon', retryAfter: 90 },
      }),
    );
    renderTab();
    await userEvent.click(screen.getByRole('button', { name: 'Download my data' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You downloaded your data a moment ago. Try again in 1 minute 30 seconds.',
    );
    expect(clicked).toEqual([]);
    expect(screen.getByRole('button', { name: 'Download my data' })).toBeEnabled();
  });

  it('shows a generic error for any other failure, and clears it on the next try', async () => {
    mocks.exportMyData.mockRejectedValueOnce(new Error('boom internals'));
    renderTab();
    await userEvent.click(screen.getByRole('button', { name: 'Download my data' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not prepare your file. Try again in a moment.',
    );
    expect(screen.queryByText(/boom internals/)).toBeNull();

    mocks.exportMyData.mockResolvedValueOnce(FILE);
    await userEvent.click(screen.getByRole('button', { name: 'Download my data' }));
    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
