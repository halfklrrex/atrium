import { Button, IconButton, type SubIcon } from '@vibe/core';
import classNames from 'classnames';
import { useIsPhone } from '../../lib/use-media-query';
import styles from './board-filters.module.css';

/**
 * A toolbar trigger: a text button next to the table, a 44 px icon button on a phone (the label
 * moves to `aria-label`). `count` is the badge for active rules.
 */
export function ToolButton({
  icon,
  label,
  text,
  count = 0,
  active = false,
  onClick,
}: {
  icon: SubIcon;
  label: string;
  text: string;
  count?: number;
  active?: boolean;
  onClick: () => void;
}) {
  const phone = useIsPhone();
  if (phone) {
    return (
      <span className={styles.iconTool}>
        <IconButton
          icon={icon}
          size="small"
          kind="tertiary"
          className={classNames(active && styles.activeButton)}
          onClick={onClick}
          aria-label={label}
        />
        {count > 0 ? (
          <span className={classNames(styles.badge, styles.iconBadge)} aria-hidden="true">
            {count}
          </span>
        ) : null}
      </span>
    );
  }
  return (
    <Button
      kind="tertiary"
      size="small"
      leftIcon={icon}
      className={classNames(active && styles.activeButton)}
      onClick={onClick}
      aria-label={label}
    >
      {text}
      {count > 0 ? <span className={styles.badge}>{count}</span> : null}
    </Button>
  );
}
