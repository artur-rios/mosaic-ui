import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { BoardProblem, BoardState } from '../stores/board-store';

const KIND_NAMES = { Normal: 'Normal project', Issue: 'Issue project' } as const;

function problemText(problem: BoardProblem, projectKey: string): string {
  switch (problem.kind) {
    case 'not-found':
      return `There is no project with the key “${projectKey}”.`;
    case 'locked':
      return "The vault's keys are not on this device: unlock the vault to see its projects.";
    case 'unavailable':
      return 'The board cannot be read right now.';
  }
}

/**
 * A project's board (UC-28 step 4): its name, kind and key, and its columns, first to last, through its Board view
 * (FR-VW-02). The cards come with the work items (UC-32 to UC-34).
 */
export function BoardScreen({ store, projectKey }: { store: StoreApi<BoardState>; projectKey: string }) {
  const available = useStore(store, (state) => state.available);
  const board = useStore(store, (state) => state.board);
  const problem = useStore(store, (state) => state.problem);
  const open = useStore(store, (state) => state.open);

  useEffect(() => {
    void open(projectKey);
  }, [open, projectKey]);

  if (!available) {
    return (
      <section aria-labelledby="board-heading">
        <h1 id="board-heading">Board</h1>
        <p>Projects need a vault: sign in to a server and create or unlock it.</p>
      </section>
    );
  }
  if (problem !== null) {
    return (
      <section aria-labelledby="board-heading">
        <h1 id="board-heading">Board</h1>
        <p role="alert">{problemText(problem, projectKey)}</p>
      </section>
    );
  }
  if (board === null) {
    return <p role="status">Reading the board…</p>;
  }
  const { project, view, columns } = board;
  return (
    <section aria-labelledby="board-heading" className="board">
      <h1 id="board-heading">{project.name}</h1>
      <p className="board-project">
        {KIND_NAMES[project.kind]} · {project.key}
      </p>
      <ol aria-label={view?.name ?? 'Board'} className="board-columns">
        {columns.map((column) => (
          <li key={column.id} aria-label={column.name} className="board-column">
            <h2>{column.name}</h2>
            <p className="board-empty">No work items.</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
