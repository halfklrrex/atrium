import {
  IDENTITY_LIMITS,
  identityNameSchema,
  type UpdateMyIdentityRequestInput,
  type UpdateMyIdentityResult,
} from '@atrium/shared';
import { Button, TextField } from '@vibe/core';
import { useEffect, useId, useRef, useState } from 'react';
import { showToast } from '../../components/toast-store';
import { UserAvatar } from '../../components/UserAvatar';
import { describeCallableError, identityCalls } from '../../lib/callables';
import styles from './IdentityEditor.module.css';
import {
  PICTURE_ACCEPT,
  PICTURE_ENCODE_MESSAGE,
  PICTURE_UNREADABLE_MESSAGE,
  PICTURE_ZOOM,
  PictureError,
  checkPictureFile,
  drawAvatar,
  encodeAvatar,
  loadPicture,
  type PictureSource,
} from './identity-picture';
import { IDENTITY_AVATAR_SIZE } from './settings-layout';

const SAVE_FAILED = 'Could not save. Check your connection and try again.';

export interface IdentityEditorProps {
  /** Whose identity is shown (also the avatar's fallback id). */
  uid: string;
  /** Set only when a Site Admin edits the AI account. */
  targetUid?: string;
  /** The name people see now. */
  name: string;
  /** The picture people see now. */
  photoURL: string | null;
  email: string | null;
  /** "Reset to Google name" is available (a name was set). */
  canResetName: boolean;
  /** "Remove picture" is available (a picture was set). */
  canRemovePicture: boolean;
  /** Called with the stored identity after any successful change. */
  onSaved?: (result: UpdateMyIdentityResult) => void;
}

/**
 * The editable identity: picture (choose, crop, remove), display name (save, reset to the Google
 * name) and the email line. Used by the Settings Identity card and by the Site Admin's edit of the
 * AI account. PROFILE-1.
 */
export function IdentityEditor({
  uid,
  targetUid,
  name,
  photoURL,
  email,
  canResetName,
  canRemovePicture,
  onSaved,
}: IdentityEditorProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What was just saved, shown until the live document catches up with it.
  const [justSaved, setJustSaved] = useState<{ name: string | null; photo: string | null } | null>(
    null,
  );
  const [seen, setSeen] = useState({ name, photoURL });
  if (seen.name !== name || seen.photoURL !== photoURL) {
    setSeen({ name, photoURL });
    setJustSaved(null);
    setDraft(null);
  }

  const shownName = justSaved?.name ?? name;
  const shownPhoto = justSaved ? justSaved.photo : photoURL;
  const value = draft ?? shownName;
  const parsed = identityNameSchema.safeParse(value);
  const dirty = parsed.success && parsed.data !== shownName;

  const fileInput = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [source, setSource] = useState<PictureSource | null>(null);
  const [zoom, setZoom] = useState<number>(PICTURE_ZOOM.min);
  const zoomId = useId();
  const nameId = useId();

  // Repaint the preview whenever the picture or the zoom changes.
  useEffect(() => {
    if (source && canvas.current) drawAvatar(canvas.current, source, zoom);
  }, [source, zoom]);
  // Free the decoded picture when it is replaced or the editor goes away.
  useEffect(() => () => source?.release(), [source]);

  const send = async (
    request: UpdateMyIdentityRequestInput,
    success: string,
  ): Promise<UpdateMyIdentityResult | null> => {
    if (saving) return null;
    setSaving(true);
    setError(null);
    try {
      const result = await identityCalls.update({
        ...request,
        ...(targetUid ? { targetUid } : {}),
      });
      onSaved?.(result);
      showToast(success, { type: 'positive' });
      return result;
    } catch (e) {
      setError(describeCallableError(e, SAVE_FAILED));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const saveName = async () => {
    if (!dirty || !parsed.success) return;
    const result = await send({ displayName: parsed.data }, 'Name saved.');
    if (result) {
      setJustSaved({ name: result.displayNameOverride ?? parsed.data, photo: shownPhoto });
      setDraft(null);
    }
  };

  const resetName = async () => {
    const result = await send({ displayName: null }, 'Name reset to your Google name.');
    if (result) {
      setJustSaved(null);
      setDraft(null);
    }
  };

  const removePicture = async () => {
    const result = await send({ picture: null }, 'Picture removed.');
    if (result) setJustSaved({ name: shownName, photo: result.photoURL });
  };

  const choose = async (file: File | undefined) => {
    if (!file) return;
    const problem = checkPictureFile(file);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    try {
      setSource(await loadPicture(file));
      setZoom(PICTURE_ZOOM.min);
    } catch (e) {
      setError(e instanceof PictureError ? e.message : PICTURE_UNREADABLE_MESSAGE);
    }
  };

  const cancelCrop = () => setSource(null);

  const savePicture = async () => {
    if (!canvas.current || saving) return;
    let dataBase64: string;
    try {
      dataBase64 = await encodeAvatar(canvas.current);
    } catch {
      setError(PICTURE_ENCODE_MESSAGE);
      return;
    }
    const result = await send({ picture: { dataBase64 } }, 'Picture saved.');
    if (result) {
      setJustSaved({ name: shownName, photo: result.photoURL });
      setSource(null);
    }
  };

  return (
    <div className={styles.editor}>
      <div className={styles.pictureColumn}>
        <UserAvatar
          uid={uid}
          name={shownName}
          photoURL={shownPhoto}
          customSize={IDENTITY_AVATAR_SIZE}
        />
        <input
          ref={fileInput}
          type="file"
          accept={PICTURE_ACCEPT}
          className={styles.fileInput}
          aria-label="Choose a picture file"
          tabIndex={-1}
          onChange={(e) => {
            void choose(e.target.files?.[0]);
            e.target.value = ''; // picking the same file again must still fire
          }}
        />
        <Button
          kind="secondary"
          size="medium"
          className={styles.tap}
          disabled={saving}
          onClick={() => fileInput.current?.click()}
        >
          Change picture
        </Button>
        <Button
          kind="tertiary"
          size="medium"
          className={styles.tap}
          disabled={saving || !canRemovePicture}
          onClick={() => void removePicture()}
        >
          Remove picture
        </Button>
      </div>

      <form
        className={styles.fields}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void saveName();
        }}
      >
        <TextField
          id={nameId}
          title="Display name"
          inputAriaLabel="Display name"
          value={value}
          onChange={(v: string) => {
            setDraft(v);
            setError(null);
          }}
          maxLength={IDENTITY_LIMITS.nameMax}
          size="medium"
          disabled={saving}
        />
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.actions}>
          <Button
            kind="primary"
            size="medium"
            type="submit"
            className={styles.tap}
            disabled={!dirty || saving}
            loading={saving}
          >
            {saving ? 'Saving…' : 'Save'}
          </Button>
          <Button
            kind="tertiary"
            size="medium"
            className={styles.tap}
            disabled={saving || !canResetName}
            onClick={() => void resetName()}
          >
            Reset to Google name
          </Button>
        </div>
        {email ? <span className={styles.email}>{email}</span> : null}
      </form>

      {source ? (
        <div className={styles.crop} role="group" aria-label="Crop your picture">
          <canvas
            ref={canvas}
            className={styles.preview}
            width={IDENTITY_LIMITS.pictureSize}
            height={IDENTITY_LIMITS.pictureSize}
            aria-hidden="true"
          />
          <label htmlFor={zoomId} className={styles.zoomLabel}>
            Zoom
          </label>
          <input
            id={zoomId}
            type="range"
            className={styles.zoom}
            min={PICTURE_ZOOM.min}
            max={PICTURE_ZOOM.max}
            step={PICTURE_ZOOM.step}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
          />
          <div className={styles.actions}>
            <Button
              kind="primary"
              size="medium"
              className={styles.tap}
              disabled={saving}
              loading={saving}
              onClick={() => void savePicture()}
            >
              Save picture
            </Button>
            <Button
              kind="tertiary"
              size="medium"
              className={styles.tap}
              disabled={saving}
              onClick={cancelCrop}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
