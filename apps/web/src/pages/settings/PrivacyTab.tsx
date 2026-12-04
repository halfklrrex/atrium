import { Button } from '@vibe/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { useUiStore } from '../../components/AppShell/ui-store';
import { aboutLinks } from '../../lib/about';
import { privacyCalls } from '../../lib/callables';
import { describeExportError, downloadJson, exportFileName } from './data-export';
import styles from './Settings.module.css';
import { SettingsCard } from './SettingsCard';

/** Settings > Privacy and data. Download my data (GDPR-2 G1) and Delete my account (G2; the callable answers "not available yet" until its switch is on). */
export function PrivacyTab() {
  const openDialog = useUiStore((s) => s.openDialog);
  const links = aboutLinks();
  const [preparing, setPreparing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const download = async () => {
    setPreparing(true);
    setFailure(null);
    try {
      const data = await privacyCalls.exportMyData();
      downloadJson(data, exportFileName(new Date()));
    } catch (e) {
      setFailure(describeExportError(e));
    } finally {
      setPreparing(false);
    }
  };

  return (
    <>
      <SettingsCard title="Your data">
        <ul className={styles.rows}>
          <li className={styles.row}>
            <span className={styles.rowText}>
              <span className={styles.rowTitle}>Privacy notice</span>
              <span className={styles.rowValue}>
                What Atrium stores, where, for how long, and your choices.
              </span>
            </span>
            <Link className={styles.link} to="/privacy">
              Read the privacy notice
            </Link>
          </li>
          <li className={styles.row}>
            <span className={styles.rowText}>
              <span className={styles.rowTitle}>Download my data</span>
              <span className={styles.rowValue}>
                Your account, settings, notifications and messages to the site admins. To export
                board content, use Export on each board.
              </span>
              {preparing ? (
                <span className={styles.rowValue} role="status">
                  Preparing your file...
                </span>
              ) : null}
              {failure ? (
                <span className={styles.errorText} role="alert">
                  {failure}
                </span>
              ) : null}
            </span>
            <Button kind="secondary" onClick={download} disabled={preparing}>
              Download my data
            </Button>
          </li>
        </ul>
      </SettingsCard>

      <SettingsCard title="Danger zone">
        <ul className={styles.rows}>
          <li className={styles.row}>
            <span className={styles.rowText}>
              <span className={styles.rowTitle}>Delete my account</span>
              <span className={styles.rowValue}>
                Permanently removes your account and your personal data.
              </span>
            </span>
            <Button
              kind="secondary"
              color="negative"
              onClick={() => openDialog({ type: 'deleteAccount' })}
            >
              Delete my account
            </Button>
          </li>
        </ul>
      </SettingsCard>

      <SettingsCard title="About Atrium">
        <ul className={styles.rows}>
          <li className={styles.row}>
            <span className={styles.rowTitle}>Source code</span>
            <a
              className={styles.link}
              href={links.source}
              target="_blank"
              rel="noopener noreferrer"
            >
              View on GitHub
            </a>
          </li>
          <li className={styles.row}>
            <span className={styles.rowTitle}>Version, license and notices</span>
            <Button kind="tertiary" onClick={() => openDialog({ type: 'about' })}>
              About Atrium
            </Button>
          </li>
        </ul>
      </SettingsCard>
    </>
  );
}
