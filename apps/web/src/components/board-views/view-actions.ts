import {
  defaultCalendarSettings,
  defaultChartSettings,
  defaultFilesViewSettings,
  defaultFormSettings,
  defaultGanttSettings,
  defaultWorkloadSettings,
  defaultKanbanSettings,
  defaultTimelineViewSettings,
  defaultViewSettings,
  uniqueViewName,
  type ViewSettings,
  type ViewType,
} from '@atrium/shared';
import { viewWrites, type BoardViewDoc } from '../../data';
import { positionAfterAll, positionBetween } from '../../lib/positions';
import { showToast } from '../toast-store';
import { newViewOwner } from './view-permissions';

export interface ViewActionCtx {
  boardId: string;
  uid: string;
  canEdit: boolean;
  /** The workspace is archived: no view can be added, changed or copied. */
  readOnly?: boolean;
  /** Tabs in order, `main` first. */
  views: readonly BoardViewDoc[];
  /** The board's first group (where a new form's responses go); missing only on a board with none. */
  firstGroupId?: string;
  /** Go to a view's URL. */
  goTo: (viewId: string, options?: { replace?: boolean }) => void;
}

const fail = (what: string, error: unknown): void => {
  console.warn(what, error);
  showToast(`${what} Check your connection and try again.`, { type: 'negative' });
};

const LABELS: Record<ViewType, string> = {
  table: 'Table',
  kanban: 'Kanban',
  calendar: 'Calendar',
  timeline: 'Timeline',
  gantt: 'Gantt',
  workload: 'Workload',
  chart: 'Chart',
  files: 'Files',
  form: 'Form',
};

/** The settings a new view of a type starts with. */
function newViewSettings(type: ViewType, firstGroupId?: string): ViewSettings {
  const base = defaultViewSettings();
  switch (type) {
    case 'table':
      return base;
    case 'form':
      return { ...base, form: defaultFormSettings(firstGroupId ?? 'main') };
    case 'kanban':
      return { ...base, kanban: defaultKanbanSettings() };
    case 'calendar':
      return { ...base, calendar: defaultCalendarSettings() };
    case 'timeline':
      return { ...base, timeline: defaultTimelineViewSettings() };
    case 'gantt':
      return { ...base, gantt: defaultGanttSettings() };
    case 'workload':
      return { ...base, workload: defaultWorkloadSettings() };
    case 'chart':
      return { ...base, chart: defaultChartSettings() };
    case 'files':
      return { ...base, files: defaultFilesViewSettings() };
    default: {
      const never: never = type;
      return never;
    }
  }
}

/** A key right after `view` (between it and the next tab). */
function positionAfter(views: readonly BoardViewDoc[], view: BoardViewDoc): string {
  const index = views.findIndex((v) => v.id === view.id);
  const next = views[index + 1];
  return positionBetween(
    view.position,
    next && next.position > view.position ? next.position : null,
  );
}

export const viewActions = {
  /** "+ Add view": a new view named after its type, last in the row, opened at once. */
  async add(ctx: ViewActionCtx, type: ViewType): Promise<void> {
    // Forms are shared views only: the callables treat a personal form view as unavailable.
    if (type === 'form' && (!ctx.canEdit || !ctx.firstGroupId)) {
      showToast(
        ctx.canEdit
          ? 'Add a group to the board before adding a form.'
          : 'Only editors can add a form.',
        { type: 'negative' },
      );
      return;
    }
    try {
      const id = await viewWrites.create(ctx.boardId, ctx.uid, {
        type,
        name: uniqueViewName(
          LABELS[type],
          ctx.views.map((v) => v.name),
        ),
        ownerId: newViewOwner(ctx.uid, ctx.canEdit),
        position: positionAfterAll(ctx.views.filter((v) => v.id !== 'main')),
        settings: newViewSettings(type, ctx.firstGroupId),
      });
      ctx.goTo(id);
    } catch (error) {
      fail('Could not add the view.', error);
    }
  },

  async rename(ctx: ViewActionCtx, view: BoardViewDoc, name: string): Promise<void> {
    const next = name.trim().slice(0, 60);
    if (!next || next === view.name) return;
    try {
      await viewWrites.rename(ctx.boardId, ctx.uid, view.id, next);
    } catch (error) {
      fail('Could not rename the view.', error);
    }
  },

  /** A copy right after the original, with the same settings. Personal stays personal. */
  async duplicate(ctx: ViewActionCtx, view: BoardViewDoc, settings?: ViewSettings): Promise<void> {
    const isForm = view.type === 'form';
    if (isForm && !ctx.canEdit) return;
    const source = settings ?? view.settings;
    // A copied form starts closed and shared: nobody should receive responses by surprise.
    const copied: ViewSettings =
      isForm && source.form
        ? { ...source, form: { ...source.form, acceptingResponses: false } }
        : source;
    try {
      const id = await viewWrites.create(ctx.boardId, ctx.uid, {
        type: view.type,
        name: uniqueViewName(
          `${view.name} copy`.slice(0, 60),
          ctx.views.map((v) => v.name),
        ),
        ownerId: isForm
          ? null
          : view.ownerId === null
            ? newViewOwner(ctx.uid, ctx.canEdit)
            : ctx.uid,
        position: positionAfter(ctx.views, view),
        settings: copied,
      });
      ctx.goTo(id);
    } catch (error) {
      fail('Could not duplicate the view.', error);
    }
  },

  /** Shared to personal or back. The copy replaces the original, so the app moves to the copy. */
  async changeScope(ctx: ViewActionCtx, view: BoardViewDoc, personal: boolean): Promise<void> {
    try {
      const id = await viewWrites.changeScope(
        ctx.boardId,
        ctx.uid,
        view,
        personal ? ctx.uid : null,
      );
      ctx.goTo(id, { replace: true });
      showToast(
        personal
          ? 'Only you can see this view now.'
          : 'Everyone on the board can see this view now.',
      );
    } catch (error) {
      fail('Could not change who sees the view.', error);
    }
  },

  /** Delete with an "Undo" toast that puts the same view back. */
  async remove(ctx: ViewActionCtx, view: BoardViewDoc, current: boolean): Promise<void> {
    try {
      await viewWrites.remove(ctx.boardId, view.id);
      if (current) ctx.goTo('main', { replace: true });
      showToast(`Deleted "${view.name}".`, {
        action: {
          label: 'Undo',
          onClick: () => {
            viewWrites.restore(ctx.boardId, ctx.uid, view).then(
              () => ctx.goTo(view.id),
              (error: unknown) => fail('Could not restore the view.', error),
            );
          },
        },
      });
    } catch (error) {
      fail('Could not delete the view.', error);
    }
  },

  /** Drag the tab `view` so it ends up at `index` among the tabs after `main`. */
  async move(ctx: ViewActionCtx, view: BoardViewDoc, index: number): Promise<void> {
    const others = ctx.views.filter((v) => v.id !== view.id && v.id !== 'main');
    const clamped = Math.max(0, Math.min(index, others.length));
    const position = positionBetween(
      others[clamped - 1]?.position ?? null,
      others[clamped]?.position ?? null,
    );
    try {
      await viewWrites.reorder(ctx.boardId, ctx.uid, view.id, position);
    } catch (error) {
      fail('Could not move the view.', error);
    }
  },
};
