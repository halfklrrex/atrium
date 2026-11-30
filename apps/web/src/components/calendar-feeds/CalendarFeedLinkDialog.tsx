import {
  Button,
  Modal,
  ModalBasicLayout,
  ModalContent,
  ModalFooter,
  ModalHeader,
  TextField,
} from '@vibe/core';
import { useState } from 'react';
import { openCalendarLink, subscribeLinks } from './calendar-feeds';
import styles from './calendar-feeds.module.css';

/**
 * The secret calendar link, shown once after a feed is created or reset. It only ever lives in
 * this component's props and state, so closing the dialog discards it.
 */
export function CalendarFeedLinkDialog({
  title,
  feedName,
  url,
  webcalUrl,
  onClose,
}: {
  title: string;
  feedName: string;
  url: string;
  webcalUrl: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const links = subscribeLinks(url, webcalUrl, feedName);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setError(null);
    } catch {
      setError('Could not copy. Select the link and copy it yourself.');
    }
  };

  return (
    <Modal
      id="calendar-feed-link-dialog"
      show
      size="medium"
      className={styles.sheet}
      closeButtonAriaLabel="Close"
      onClose={onClose}
    >
      <ModalBasicLayout>
        <ModalHeader title={title} />
        <ModalContent>
          <div className={styles.stack}>
            <p className={styles.notice} role="alert">
              Anyone with this link can see these items. You won&apos;t be able to see it again.
              Reset the feed if it leaks.
            </p>
            <div className={styles.linkRow}>
              <div className={styles.linkField}>
                <TextField
                  inputAriaLabel="Feed link"
                  title="Feed link"
                  value={url}
                  readonly
                  autoFocus
                  size="medium"
                  onChange={() => undefined}
                />
              </div>
              <Button kind="secondary" onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <span className={styles.srOnly} role="status" aria-live="polite">
              {copied ? 'Copied' : ''}
            </span>
            {error ? (
              <p className={styles.error} role="alert">
                {error}
              </p>
            ) : null}
            <div className={styles.subscribe}>
              <Button onClick={() => openCalendarLink(links.apple)}>
                Subscribe on this device
              </Button>
              <div className={styles.providers}>
                <Button kind="secondary" onClick={() => openCalendarLink(links.apple)}>
                  Apple Calendar
                </Button>
                <Button kind="secondary" onClick={() => openCalendarLink(links.google)}>
                  Google Calendar
                </Button>
                <Button kind="secondary" onClick={() => openCalendarLink(links.outlook)}>
                  Outlook
                </Button>
              </div>
            </div>
          </div>
        </ModalContent>
      </ModalBasicLayout>
      <ModalFooter primaryButton={{ text: 'Done', onClick: onClose }} />
    </Modal>
  );
}
