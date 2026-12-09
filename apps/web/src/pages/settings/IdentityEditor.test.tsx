import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IdentityEditor, type IdentityEditorProps } from './IdentityEditor';
import {
  PICTURE_ENCODE_MESSAGE,
  PICTURE_SIZE_MESSAGE,
  PICTURE_TYPE_MESSAGE,
  PICTURE_PIXELS_MESSAGE,
  PICTURE_UNREADABLE_MESSAGE,
  PictureError,
  PICTURE_MAX_UPLOAD_BYTES,
} from './identity-picture';

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  showToast: vi.fn(),
  loadPicture: vi.fn(),
  drawAvatar: vi.fn(),
  encodeAvatar: vi.fn(),
  release: vi.fn(),
}));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../auth/auth-context', () => ({ useAuth: () => ({ user: { uid: 'u1' } }) }));
vi.mock('../../lib/callables', () => ({
  identityCalls: { update: (...args: unknown[]) => mocks.update(...args) },
  describeCallableError: (e: { code?: string; message?: string }, fallback: string) =>
    e.code === 'functions/resource-exhausted' ? (e.message ?? fallback) : fallback,
}));
vi.mock('../../components/toast-store', () => ({ showToast: mocks.showToast }));
vi.mock('./identity-picture', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  loadPicture: (...args: unknown[]) => mocks.loadPicture(...args),
  drawAvatar: (...args: unknown[]) => mocks.drawAvatar(...args),
  encodeAvatar: (...args: unknown[]) => mocks.encodeAvatar(...args),
}));

const base: IdentityEditorProps = {
  uid: 'u1',
  name: 'Avery Quinn',
  photoURL: null,
  email: 'avery@example.com',
  canResetName: false,
  canRemovePicture: false,
};

const ok = { displayNameOverride: 'Ave', photoVersion: null, photoURL: null };
const png = (size = 1000) => {
  const file = new File(['x'], 'me.png', { type: 'image/png' });
  Object.defineProperty(file, 'size', { value: size });
  return file;
};
const upload = userEvent.setup({ applyAccept: false });

const saveButton = () => screen.getByRole('button', { name: /^Save$|^Saving/ });
const disabled = (el: HTMLElement) => el.getAttribute('aria-disabled') === 'true';

function renderEditor(props: Partial<IdentityEditorProps> = {}) {
  return render(<IdentityEditor {...base} {...props} />);
}

describe('IdentityEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.update.mockResolvedValue(ok);
    mocks.loadPicture.mockResolvedValue({
      image: {},
      width: 400,
      height: 300,
      release: mocks.release,
    });
    mocks.encodeAvatar.mockResolvedValue('QUJD');
  });

  it('default: shows the name, the email, and nothing to save, reset or remove', () => {
    renderEditor();
    expect(screen.getByLabelText('Display name')).toHaveValue('Avery Quinn');
    expect(screen.getByText('avery@example.com')).toBeVisible();
    expect(disabled(saveButton())).toBe(true);
    expect(disabled(screen.getByRole('button', { name: 'Reset to Google name' }))).toBe(true);
    expect(disabled(screen.getByRole('button', { name: 'Remove picture' }))).toBe(true);
    expect(disabled(screen.getByRole('button', { name: 'Change picture' }))).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('enables Reset and Remove when a name and a picture were set', () => {
    renderEditor({ canResetName: true, canRemovePicture: true });
    expect(disabled(screen.getByRole('button', { name: 'Reset to Google name' }))).toBe(false);
    expect(disabled(screen.getByRole('button', { name: 'Remove picture' }))).toBe(false);
  });

  it('dirty: Save enables for a changed name, and stays off when empty or back to the same', async () => {
    renderEditor();
    const field = screen.getByLabelText('Display name');
    await userEvent.type(field, 'x');
    expect(disabled(saveButton())).toBe(false);
    await userEvent.clear(field);
    expect(disabled(saveButton())).toBe(true);
    await userEvent.type(field, '   ');
    expect(disabled(saveButton())).toBe(true);
    await userEvent.clear(field);
    await userEvent.type(field, '  Avery Quinn ');
    expect(disabled(saveButton())).toBe(true);
  });

  it('limits the name to 60 characters', () => {
    renderEditor();
    expect(screen.getByLabelText('Display name')).toHaveAttribute('maxlength', '60');
  });

  it('saves the trimmed name through the callable and keeps showing it', async () => {
    renderEditor();
    const field = screen.getByLabelText('Display name');
    await userEvent.clear(field);
    await userEvent.type(field, '  Ave  ');
    await userEvent.click(saveButton());
    expect(mocks.update).toHaveBeenCalledWith({ displayName: 'Ave' });
    expect(mocks.showToast).toHaveBeenCalledWith('Name saved.', { type: 'positive' });
    expect(screen.getByLabelText('Display name')).toHaveValue('Ave');
    expect(disabled(saveButton())).toBe(true);
  });

  it('saving: the button shows Saving and the form is locked until the call ends', async () => {
    let finish: (v: unknown) => void = () => {};
    mocks.update.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderEditor();
    await userEvent.type(screen.getByLabelText('Display name'), 'x');
    await userEvent.click(saveButton());
    expect(screen.getByRole('button', { name: /Saving/ })).toBeVisible();
    expect(disabled(screen.getByRole('button', { name: 'Change picture' }))).toBe(true);
    await act(async () => finish(ok));
    expect(screen.queryByRole('button', { name: /Saving/ })).toBeNull();
  });

  it('error: shows the message inline and keeps the typed text', async () => {
    mocks.update.mockRejectedValue(new Error('offline'));
    renderEditor();
    await userEvent.type(screen.getByLabelText('Display name'), 'x');
    await userEvent.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save. Check your connection and try again.',
    );
    expect(screen.getByLabelText('Display name')).toHaveValue('Avery Quinnx');
    expect(disabled(saveButton())).toBe(false);
  });

  it('error: shows the server explanation for the hourly limit and clears it on typing', async () => {
    mocks.update.mockRejectedValue({
      code: 'functions/resource-exhausted',
      message: 'You can change your name or picture 10 times an hour. Try again later.',
    });
    renderEditor();
    await userEvent.type(screen.getByLabelText('Display name'), 'x');
    await userEvent.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('10 times an hour');
    await userEvent.type(screen.getByLabelText('Display name'), 'y');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reset: sends displayName null and shows the Google name again', async () => {
    mocks.update.mockResolvedValue({
      displayNameOverride: null,
      photoVersion: null,
      photoURL: null,
    });
    renderEditor({ name: 'Ave', canResetName: true });
    await userEvent.click(screen.getByRole('button', { name: 'Reset to Google name' }));
    expect(mocks.update).toHaveBeenCalledWith({ displayName: null });
    expect(mocks.showToast).toHaveBeenCalledWith('Name reset to your Google name.', {
      type: 'positive',
    });
  });

  it('remove: sends picture null', async () => {
    const onSaved = vi.fn();
    mocks.update.mockResolvedValue({
      displayNameOverride: null,
      photoVersion: null,
      photoURL: 'g.png',
    });
    renderEditor({ canRemovePicture: true, photoURL: 'a.webp', onSaved });
    await userEvent.click(screen.getByRole('button', { name: 'Remove picture' }));
    expect(mocks.update).toHaveBeenCalledWith({ picture: null });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ photoURL: 'g.png' }));
    expect(screen.getByRole('img', { name: 'Avery Quinn' })).toHaveAttribute('src', 'g.png');
  });

  it('passes targetUid when a Site Admin edits the AI account', async () => {
    renderEditor({ targetUid: 'ai-1', canResetName: true });
    await userEvent.type(screen.getByLabelText('Display name'), 'x');
    await userEvent.click(saveButton());
    expect(mocks.update).toHaveBeenCalledWith({ displayName: 'Avery Quinnx', targetUid: 'ai-1' });
  });

  it('refuses a file of the wrong type with a clear message and does not open the cropper', async () => {
    renderEditor();
    const gif = new File(['x'], 'me.gif', { type: 'image/gif' });
    await upload.upload(screen.getByLabelText('Choose a picture file'), gif);
    expect(await screen.findByRole('alert')).toHaveTextContent(PICTURE_TYPE_MESSAGE);
    expect(mocks.loadPicture).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Crop your picture' })).toBeNull();
  });

  it('refuses a file over 5 MB', async () => {
    renderEditor();
    await upload.upload(
      screen.getByLabelText('Choose a picture file'),
      png(PICTURE_MAX_UPLOAD_BYTES + 1),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(PICTURE_SIZE_MESSAGE);
    expect(mocks.loadPicture).not.toHaveBeenCalled();
  });

  it('says so when the file cannot be decoded', async () => {
    mocks.loadPicture.mockRejectedValue(new Error('bad image'));
    renderEditor();
    await upload.upload(screen.getByLabelText('Choose a picture file'), png());
    expect(await screen.findByRole('alert')).toHaveTextContent(PICTURE_UNREADABLE_MESSAGE);
  });

  it('shows the megapixel message for a picture with too many pixels', async () => {
    mocks.loadPicture.mockRejectedValue(new PictureError(PICTURE_PIXELS_MESSAGE));
    renderEditor();
    await upload.upload(screen.getByLabelText('Choose a picture file'), png());
    expect(await screen.findByRole('alert')).toHaveTextContent(PICTURE_PIXELS_MESSAGE);
  });

  it('crop: opens the cropper, redraws on zoom, and sends the shrunk picture', async () => {
    renderEditor();
    await upload.upload(screen.getByLabelText('Choose a picture file'), png());
    expect(await screen.findByRole('group', { name: 'Crop your picture' })).toBeVisible();
    expect(mocks.drawAvatar).toHaveBeenCalled();
    const before = mocks.drawAvatar.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Zoom'), { target: { value: '2' } });
    expect(mocks.drawAvatar.mock.calls.length).toBeGreaterThan(before);
    expect(mocks.drawAvatar.mock.lastCall?.[2]).toBe(2);

    mocks.update.mockResolvedValue({
      displayNameOverride: null,
      photoVersion: 3,
      photoURL: 'https://atrium-workboards.web.app/avatar/u1?v=3',
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save picture' }));
    expect(mocks.update).toHaveBeenCalledWith({ picture: { dataBase64: 'QUJD' } });
    expect(screen.queryByRole('group', { name: 'Crop your picture' })).toBeNull();
    expect(screen.getByRole('img', { name: 'Avery Quinn' })).toHaveAttribute(
      'src',
      'https://atrium-workboards.web.app/avatar/u1?v=3',
    );
    expect(mocks.release).toHaveBeenCalled();
  });

  it('crop: Cancel closes the cropper without calling the server', async () => {
    renderEditor();
    await upload.upload(screen.getByLabelText('Choose a picture file'), png());
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Crop your picture' })).toBeNull();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('crop: a browser that cannot make a WebP gets a clear message and keeps the cropper', async () => {
    mocks.encodeAvatar.mockRejectedValue(new Error('x'));
    renderEditor();
    await upload.upload(screen.getByLabelText('Choose a picture file'), png());
    await userEvent.click(await screen.findByRole('button', { name: 'Save picture' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(PICTURE_ENCODE_MESSAGE);
    expect(screen.getByRole('group', { name: 'Crop your picture' })).toBeVisible();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('crop: a failed upload keeps the cropper open with the error', async () => {
    mocks.update.mockRejectedValue(new Error('offline'));
    renderEditor();
    await upload.upload(screen.getByLabelText('Choose a picture file'), png());
    await userEvent.click(await screen.findByRole('button', { name: 'Save picture' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save.');
    expect(screen.getByRole('group', { name: 'Crop your picture' })).toBeVisible();
  });
});
