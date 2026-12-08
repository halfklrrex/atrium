type Stamp = { toMillis(): number } | null | undefined;

interface PostLike {
  content: string;
  contentDoc?: Record<string, unknown> | null;
  createdAt?: Stamp;
  updatedAt?: Stamp;
}

/**
 * The document the editor opens with: the stored rich doc, or one paragraph per line of the plain
 * text for an older post (its mention spans become plain text).
 */
export function docForEditing(post: PostLike): Record<string, unknown> {
  if (post.contentDoc) return post.contentDoc;
  return {
    type: 'doc',
    content: post.content.split('\n').map((line) => ({
      type: 'paragraph',
      ...(line ? { content: [{ type: 'text', text: line }] } : {}),
    })),
  };
}

/** A post was edited when its `updatedAt` is later than `createdAt` (likes leave it alone). */
export function isEdited(post: PostLike): boolean {
  const created = post.createdAt?.toMillis();
  const updated = post.updatedAt?.toMillis();
  return created !== undefined && updated !== undefined && updated > created;
}

/** The "Edited" label's tooltip: "Edited Dec 8, 2026, 4:12 PM". */
export function editedTitle(updatedAt: Stamp, locale?: string): string {
  if (!updatedAt) return 'Edited';
  const when = new Date(updatedAt.toMillis()).toLocaleString(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return `Edited ${when}`;
}
