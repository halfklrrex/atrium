import { useAuth } from '../../auth/auth-context';
import { useMyIdentity } from '../../data/my-identity';
import styles from './Settings.module.css';
import { IdentityEditor } from './IdentityEditor';

/** Your name and picture: what people in your workspaces see. Editable (PROFILE-1). */
export function IdentityCard() {
  const { user } = useAuth();
  const me = useMyIdentity();
  return (
    <section className={styles.card} aria-label="Your profile">
      <IdentityEditor
        uid={user?.uid ?? ''}
        name={me.name}
        photoURL={me.photoURL}
        email={me.email}
        canResetName={me.hasNameOverride}
        canRemovePicture={me.hasPictureOverride}
      />
    </section>
  );
}
