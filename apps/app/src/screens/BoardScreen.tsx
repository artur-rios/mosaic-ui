import type { Project } from '@mosaic/core';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { BoardProblem, BoardState } from '../stores/board-store';
import { ProjectFormField } from './ProjectFormField';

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

/** Renaming the project (UC-29): its name and key as they are, each refusal said by its field, or of the device. */
function RenameProjectForm({
  store,
  project,
  onDone,
}: {
  store: StoreApi<BoardState>;
  project: Project;
  onDone: () => void;
}) {
  const renaming = useStore(store, (state) => state.renaming);
  const problem = useStore(store, (state) => state.renameProblem);
  const rename = useStore(store, (state) => state.rename);
  const [name, setName] = useState(project.name);
  const [key, setKey] = useState(project.key);

  async function submit() {
    if ((await rename({ name, key })) !== null) {
      onDone();
    }
  }

  return (
    <form
      aria-label="Rename project"
      className="project-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {problem?.field === null ? <p role="alert">{problem.message}</p> : null}
      <ProjectFormField
        label="Name"
        value={name}
        error={problem?.field === 'name' ? problem.message : undefined}
        onChange={setName}
      />
      <ProjectFormField
        label="Key"
        hint="Up to 20 lowercase letters, digits and hyphens: it addresses the project and its issues, which the old key no longer does."
        value={key}
        error={problem?.field === 'key' ? problem.message : undefined}
        onChange={setKey}
      />
      <div className="project-form-actions">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" disabled={renaming}>
          Save
        </button>
      </div>
    </form>
  );
}

/**
 * A project's board (UC-28 step 4): its name, kind and key, and its columns, first to last, through its Board view
 * (FR-VW-02). The cards come with the work items (UC-32 to UC-34). Rename in its header renames the project or gives it
 * another key (UC-29); once its key changes, here or on another device, `onKeyChanged` takes the board to its new
 * address, the old key addressing nothing.
 */
export function BoardScreen({
  store,
  projectKey,
  onKeyChanged,
}: {
  store: StoreApi<BoardState>;
  projectKey: string;
  onKeyChanged?: (key: string) => void;
}) {
  const available = useStore(store, (state) => state.available);
  const opened = useStore(store, (state) => state.opened);
  const board = useStore(store, (state) => state.board);
  const problem = useStore(store, (state) => state.problem);
  const open = useStore(store, (state) => state.open);
  const clearRenameProblem = useStore(store, (state) => state.clearRenameProblem);
  const [renaming, setRenaming] = useState(false);

  useEffect(() => {
    void open(projectKey);
  }, [open, projectKey]);

  // Only the board this address opened follows its key: another one still on screen is about to be replaced.
  const movedTo =
    opened === projectKey && board !== null && board.project.key !== projectKey ? board.project.key : null;
  useEffect(() => {
    if (movedTo !== null) {
      onKeyChanged?.(movedTo);
    }
  }, [movedTo, onKeyChanged]);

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
      {renaming ? (
        <RenameProjectForm
          store={store}
          project={project}
          onDone={() => {
            clearRenameProblem();
            setRenaming(false);
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            setRenaming(true);
          }}
        >
          Rename
        </button>
      )}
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
