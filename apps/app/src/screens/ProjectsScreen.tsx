import type { Project, ProjectKind } from '@mosaic/core';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { ProjectCameBack, ProjectsProblem, ProjectsState } from '../stores/projects-store';
import { ProjectFormField } from './ProjectFormField';

const KIND_NAMES: Readonly<Record<ProjectKind, string>> = { Normal: 'Normal project', Issue: 'Issue project' };

const PROBLEMS: Readonly<Record<ProjectsProblem['kind'], string>> = {
  locked: "The vault's keys are not on this device: unlock the vault to see its projects.",
  unavailable: 'The projects cannot be read right now.',
};

function openWorkItems(count: number): string {
  return `${String(count)} open work item${count === 1 ? '' : 's'}`;
}

function ProjectRow({ project, onOpen }: { project: Project; onOpen: (key: string) => void }) {
  return (
    <li aria-label={project.name} className="project-item">
      <a
        href={`#${project.key}`}
        className="project-name"
        onClick={(event) => {
          event.preventDefault();
          onOpen(project.key);
        }}
      >
        {project.name}
      </a>
      <span className="project-kind">{KIND_NAMES[project.kind]}</span>
      <code className="project-key">{project.key}</code>
      <span className="project-open">{openWorkItems(project.openWorkItems)}</span>
    </li>
  );
}

/** Creating a project (step 2): its kind, its name, and its key, suggested from the name until the User types one. */
function NewProjectForm({
  store,
  onCreated,
  onCancel,
}: {
  store: StoreApi<ProjectsState>;
  onCreated: (key: string) => void;
  onCancel: () => void;
}) {
  const creating = useStore(store, (state) => state.creating);
  const problem = useStore(store, (state) => state.createProblem);
  const suggestKey = useStore(store, (state) => state.suggestKey);
  const create = useStore(store, (state) => state.create);
  const [kind, setKind] = useState<ProjectKind>('Normal');
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const keyTyped = useRef(false);
  const suggestions = useRef(0);

  function changeName(value: string) {
    setName(value);
    if (keyTyped.current) {
      return;
    }
    // Only the suggestion for the latest name may fill the key.
    const suggestion = ++suggestions.current;
    void suggestKey(value).then((suggested) => {
      if (suggestion === suggestions.current && !keyTyped.current) {
        setKey(suggested);
      }
    });
  }

  async function submit() {
    suggestions.current += 1;
    const created = await create({ kind, name, key });
    if (created !== null) {
      onCreated(created.key);
    }
  }

  return (
    <form
      aria-label="New project"
      className="project-form card"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <fieldset>
        <legend>Kind</legend>
        {(['Normal', 'Issue'] as const).map((each) => (
          <label key={each}>
            <input
              type="radio"
              name="project-kind"
              value={each}
              checked={kind === each}
              onChange={() => {
                setKind(each);
              }}
            />
            {KIND_NAMES[each]}
          </label>
        ))}
      </fieldset>
      <ProjectFormField
        label="Name"
        value={name}
        error={problem?.field === 'name' ? problem.message : undefined}
        onChange={changeName}
      />
      <ProjectFormField
        label="Key"
        hint="Up to 20 lowercase letters, digits and hyphens: it addresses the project and its issues."
        value={key}
        error={problem?.field === 'key' ? problem.message : undefined}
        onChange={(value) => {
          keyTyped.current = true;
          setKey(value);
        }}
      />
      <div className="project-form-actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" disabled={creating}>
          Create project
        </button>
      </div>
    </form>
  );
}

/** The projects deleted here that came back because another device changed them meanwhile (UC-31, FR-SY-27). */
function describeCameBack(cameBack: readonly ProjectCameBack[]): string {
  const [only] = cameBack;
  return cameBack.length === 1 && only !== undefined
    ? `“${only.name}” came back from the Trash: ${only.by} changed it before the deletion reached it.`
    : `${String(cameBack.length)} projects came back from the Trash: another device changed them before the deletion reached it.`;
}

/**
 * The projects (UC-28): each with its kind, key and open work items, the Inbox first, then by name (step 1, FR-PJ-09),
 * and creating one, normal or issue, with a name and a key suggested from it (step 2); a refusal says why, by its field
 * (AF-01 to AF-03), or of the device (AF-04), and a project created opens its board (step 4). A project deleted here
 * that another device changed meanwhile came back whole, which it says, naming that device (UC-31, FR-SY-27).
 */
export function ProjectsScreen({ store, onOpen }: { store: StoreApi<ProjectsState>; onOpen: (key: string) => void }) {
  const available = useStore(store, (state) => state.available);
  const projects = useStore(store, (state) => state.projects);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const createProblem = useStore(store, (state) => state.createProblem);
  const load = useStore(store, (state) => state.load);
  const cameBack = useStore(store, (state) => state.cameBack);
  const clearCameBack = useStore(store, (state) => state.clearCameBack);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);

  if (!available) {
    return (
      <section aria-labelledby="projects-heading">
        <h1 id="projects-heading">Projects</h1>
        <p>Projects need a vault: sign in to a server and create or unlock it.</p>
      </section>
    );
  }

  return (
    <section aria-labelledby="projects-heading" className="projects">
      <h1 id="projects-heading">Projects</h1>
      {createProblem?.field === null ? <p role="alert">{createProblem.message}</p> : null}
      {loadProblem === null ? null : <p role="alert">{PROBLEMS[loadProblem.kind]}</p>}
      {cameBack.length === 0 ? null : (
        <div role="status" aria-label="Came back" className="projects-came-back">
          <p>{describeCameBack(cameBack)}</p>
          <button type="button" className="button-quiet" onClick={clearCameBack}>
            Dismiss
          </button>
        </div>
      )}
      {adding ? (
        <NewProjectForm
          store={store}
          onCreated={(key) => {
            setAdding(false);
            onOpen(key);
          }}
          onCancel={() => {
            setAdding(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="button-primary"
          onClick={() => {
            setAdding(true);
          }}
        >
          New project
        </button>
      )}
      {projects === null && loadProblem === null ? (
        <p role="status" className="state-note">
          Reading the projects…
        </p>
      ) : null}
      {projects?.length === 0 ? <p className="state-note">No projects yet.</p> : null}
      {projects === null || projects.length === 0 ? null : (
        <ul aria-label="Projects" className="project-list">
          {projects.map((project) => (
            <ProjectRow key={project.id} project={project} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </section>
  );
}
