import {
  ACTIVITY_LIMITS,
  INBOX_LIMITS,
  NOTIFICATION_LIMITS,
  WEBHOOK_DELIVERY_RETENTION_DAYS,
} from '@atrium/shared';

/**
 * The text of the privacy notice (`/privacy`), kept apart from the page so it is easy to review.
 * Every claim here is checked against the code and the infrastructure (PRIVACY-1,
 * docs/specs/PRIVACY-1-notice-and-complaints.md); change this file in the same PR as the behaviour.
 * No person's name, email or account URL belongs here (public repository).
 */

/** Shown at the top of the page; change it whenever the text changes. */
export const PRIVACY_LAST_UPDATED = '18 December 2026';

/** `purgeTrash` (functions/src/lib/purge.ts, `THIRTY_DAYS_MS`) removes deleted boards and items after 30 days. */
export const TRASH_RETENTION_DAYS = 30;
/** The Firestore scheduled backup of the app database keeps each backup 98 days (retention 8467200s). */
export const BACKUP_RETENTION_DAYS = 98;
/** `system/apiAudit/entries` carries `expiresAt` = 90 days (functions/src/api/audit.ts, `API_AUDIT_TTL_MS`). */
export const API_AUDIT_RETENTION_DAYS = 90;
/** Cloud Logging `_Default` bucket retention (`gcloud logging buckets describe _Default`). */
export const LOG_RETENTION_DAYS = 30;

export interface PrivacySection {
  id: string;
  heading: string;
  /** Plain paragraphs, shown before the list. */
  paragraphs?: string[];
  /** Bullet points. */
  items?: string[];
}

export const PRIVACY_ABOUT =
  'Atrium is a private, non-commercial work-management app run by one person for family and friends. It is invite-only, it is not a company and it does not sell anything. The people who run it are called "the site admins" below.';

export const PRIVACY_SECTIONS: PrivacySection[] = [
  {
    id: 'stores',
    heading: 'What Atrium stores',
    items: [
      'From your Google account, when you sign in: your name, email address, profile photo link and an account id. Google tells Atrium nothing else. Firebase Authentication also keeps when your account was created and when you last signed in.',
      'What you create: workspaces, boards, items, updates, replies, likes, mentions, files and images, automations, dashboards, forms and views.',
      `A record of changes on each board (who changed what, with their name and photo), deleted after ${ACTIVITY_LIMITS.retentionDays} days.`,
      'Who is looking at a board right now (name and photo), gone after an hour.',
      'The display name and profile picture you set in Settings, only if you set them: the name, a small 256 x 256 picture, and the times of your changes in the last hour (to limit how often they can change). They replace your Google name and photo in Atrium until you reset or remove them.',
      'Your settings: theme, time zone, notification choices, favorite and recently visited boards.',
      'Your profile, only the parts you choose to fill in: a title, a short "about" text, a location, your birthday (day and month, never the year) and whether to show your local time. All of it is optional. Atrium never asks for a phone number.',
      'Teams that the owners and admins of a workspace create: the team name and which members belong to it.',
      `Notifications sent to you, deleted after ${NOTIFICATION_LIMITS.retentionDays} days.`,
      'API tokens, only if you create them in Settings: the token itself is stored only as a hash, so it cannot be read back; Atrium keeps its name, its first few characters, its access (read or write), the workspaces it is limited to, when it was created, when it expires and when it was last used, until you revoke it or it expires.',
      'Push notifications, only if you turn them on for a device: a device token, the browser and device type, and when it was last used.',
      `Messages you send to the site admins (feedback, appeals, complaints and data requests): the text, your name, email and photo link. Closed conversations are deleted after ${INBOX_LIMITS.retentionDays} days.`,
      `Webhooks, only if a board owner sets them up: an incoming webhook URL is stored only as a hash (so it cannot be read back) with the hook's name and its owner; an outgoing webhook keeps the address the owner chose, and each delivery (event id, item id and name, who made the change and the changed values, never email addresses) is queued by id and deleted after ${WEBHOOK_DELIVERY_RETENTION_DAYS} days.`,
      'Friends, only if you use them: for each friend, their name, picture and email address and the date you became friends. Friend requests you send or receive: who sent it, their name and picture, whether it is waiting or accepted, and when it was sent and expires; for requests you send, the email address you typed, kept in a list only you can see. If you decline a request, a private note that you declined it (only you can see it) and, kept only on the server, a block that stops the same person asking again until the original request would have expired (up to 14 days). The times of the friend requests you sent in the last hour (to limit how many you can send).',
      `If you use the Atrium API with a personal access token, each call is logged for ${API_AUDIT_RETENTION_DAYS} days: the route, the board id, the result, the time, the token id and your user id, but never the request body and never the token itself.`,
    ],
  },
  {
    id: 'who',
    heading: 'Who can see it',
    paragraphs: [
      "The members of a workspace see each other's name, photo and email address, the profile details you filled in (title, about, location, birthday day and month, and your local time only if you turned that on), the teams in the workspace and who belongs to them, and the boards they have access to. A profile picture you set in Atrium can be opened by anyone who has its link, without signing in; the link contains only your account id. Your profile details are not shown to people who share no workspace with you. Friends are different: when you accept a friend request, or someone accepts yours, each of you sees the other's name, picture and email address in Settings and in the invite and share dialogs, even without a shared workspace. Anyone with an Atrium account who knows your email address can send you a friend request; you then see their name and picture. They are never told whether your email has an account, and never told if you decline. Removing a friend is silent and removes the friendship on both sides; boards and workspaces you already share stay as they are. The site admins can see the list of accounts (name, email, status), and can change the name and picture of the AI account only. They can also see the messages you send them. Nobody else.",
    ],
  },
  {
    id: 'not',
    heading: 'What Atrium does not do',
    paragraphs: [
      'No ads, no analytics, no tracking, and no selling or sharing of your data. Atrium sends no email.',
    ],
  },
  {
    id: 'where',
    heading: 'Where it is kept',
    paragraphs: [
      "On Google Cloud and Firebase, in Europe: the database in Google's European multi-region (eur3), and files and server code in Belgium (europe-west1). The app's pages are served from Google's worldwide network. Push notifications pass through Firebase Cloud Messaging and your browser's push service (for example Apple's, Google's, Mozilla's or Microsoft's). Signing in happens on Google's own pages, and Google profile photos load from Google's servers, so your browser contacts Google when it shows one. A picture you set in Atrium is stored with the files in Belgium and served by Atrium itself. Atrium's fonts are served by Atrium itself, not by Google Fonts.",
    ],
  },
  {
    id: 'device',
    heading: 'On your device',
    paragraphs: [
      "Atrium uses your browser's storage only to work, never to track you: to keep you signed in, to remember your theme and layout choices (sidebar, table settings, the last view of each board, recently used emoji, whether push is on for this device), and to keep a copy of the boards you opened so they load fast and work offline. That copy stays on the device until you clear your browser's site data, including after you sign out. A small background script (a service worker) shows push notifications and nothing else. There are no tracking cookies, so there is no cookie banner.",
    ],
  },
  {
    id: 'long',
    heading: 'How long it is kept',
    paragraphs: [
      `As long as your account exists, except: deleted items and boards are removed after ${TRASH_RETENTION_DAYS} days, the change record after ${ACTIVITY_LIMITS.retentionDays} days, notifications after ${NOTIFICATION_LIMITS.retentionDays} days, and closed messages to the site admins after ${INBOX_LIMITS.retentionDays} days. Daily backups keep a copy for up to ${BACKUP_RETENTION_DAYS} days, and server logs (which can include your account id and IP address) are kept for about ${LOG_RETENTION_DAYS} days. Your display name and picture are kept until you reset or remove them, or delete your account. A removed picture is deleted from storage at once, but browsers that already showed it may keep their own copy for up to a year. A friend request is deleted 14 days after it was sent if nobody answers it, and a day after it is accepted; a decline note is deleted when the request would have expired, and the block after a decline when it ends. Friends stay until either of you removes the other or deletes your account. Deleting your account removes your friendships on both sides and every friend request you sent or received. Your data download lists your friends (name and date) and your friend requests.`,
    ],
  },
];

export const PRIVACY_CHANGES = 'If this notice changes, the date at the top changes too.';
