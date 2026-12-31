import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { FoundTask, TaskLinkState } from '../stores/task-link-store';

const SAID: Readonly<Record<Exclude<FoundTask['state'], 'finding' | 'open'>, string>> = {
  trashed: 'This task is in the Trash: restore it from there to open it.',
  gone: 'This task is not on this device: it was deleted for good, or it has not synced here yet.',
  unavailable: 'The task cannot be looked for right now. Try again.',
};

/**
 * A link to a task (UC-37: the link a checklist line became): the task with the id `taskId` is looked for, and found,
 * `onFound` opens its project's board with it; in the Trash or gone, it says so.
 */
export function TaskLinkScreen({
  store,
  taskId,
  onFound,
}: {
  store: StoreApi<TaskLinkState>;
  taskId: string;
  onFound: (projectKey: string, taskId: string) => void;
}) {
  const available = useStore(store, (state) => state.available);
  const found = useStore(store, (state) => state.found);
  const find = useStore(store, (state) => state.find);

  useEffect(() => {
    void find(taskId);
  }, [find, taskId]);

  const open = found.state === 'open' ? found : null;
  useEffect(() => {
    if (open !== null) {
      onFound(open.projectKey, open.taskId);
    }
  }, [open, onFound]);

  if (!available) {
    return (
      <section className="screen-steps screen-card" aria-labelledby="task-link-heading">
        <h1 id="task-link-heading">Task</h1>
        <p>Tasks need a vault: sign in to a server and create or unlock it.</p>
      </section>
    );
  }
  if (found.state === 'finding' || found.state === 'open') {
    return (
      <p role="status" className="state-note">
        Looking for the task…
      </p>
    );
  }
  return (
    <section className="screen-steps screen-card" aria-labelledby="task-link-heading">
      <h1 id="task-link-heading">Task</h1>
      <p role="alert">{SAID[found.state]}</p>
    </section>
  );
}
