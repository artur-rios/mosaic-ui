import { eq } from 'drizzle-orm';

import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import type { TakenAwayProject, TakenAwayProjects } from '../sync/sync-engine';

// The projects taken from an agent device (UC-60 step 5), kept in its settings (`app_setting`), never synced: the ones it
// refuses from then on, naming why, and what it has not said yet of what it lost, which it says once.

const PROJECTS_KEY = 'agent.taken-away-projects';
const NOTICE_KEY = 'agent.taken-away-notice';

/** What refuses an agent device a project taken from it (UC-60 step 5, FR-CL-12): it works only in its own. */
export function agentProjectTakenAway(name: string): string {
  return `This agent device no longer has the project “${name}”: a full device took it away, and an agent device works only in its own projects.`;
}

/** The projects taken from this agent device, and what it lost with them that it has not said yet. */
export class TakenAwayProjectsRecord {
  constructor(private readonly store: () => Promise<RecordStore>) {}

  /** Keeps what a sync dropped (SyncEngine's `onProjectsTakenAway`): the projects, and a notice not said yet. */
  async add(taken: TakenAwayProjects): Promise<void> {
    const known = await this.list();
    const projects = [...known.filter((each) => !taken.projects.some((p) => p.id === each.id)), ...taken.projects];
    const notice = await this.read<TakenAwayProjects>(NOTICE_KEY);
    await this.write(PROJECTS_KEY, projects);
    await this.write(NOTICE_KEY, {
      projects: [...(notice?.projects ?? []), ...taken.projects],
      unsentChanges: (notice?.unsentChanges ?? 0) + taken.unsentChanges,
    });
  }

  /** The projects taken from this device. */
  async list(): Promise<TakenAwayProject[]> {
    return (await this.read<TakenAwayProject[]>(PROJECTS_KEY)) ?? [];
  }

  /** What was lost and not said yet, then nothing: it is said once. */
  async takeNotice(): Promise<TakenAwayProjects | null> {
    const notice = await this.read<TakenAwayProjects>(NOTICE_KEY);
    if (notice !== null) {
      const { db } = await this.store();
      await db.delete(appSetting).where(eq(appSetting.key, NOTICE_KEY));
    }
    return notice;
  }

  private async read<T>(key: string): Promise<T | null> {
    const { db } = await this.store();
    const rows = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.key, key)).limit(1);
    const value = rows[0]?.value;
    if (value === undefined) {
      return null;
    }
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }

  private async write(key: string, value: unknown): Promise<void> {
    const { db } = await this.store();
    const text = JSON.stringify(value);
    await db
      .insert(appSetting)
      .values({ key, value: text })
      .onConflictDoUpdate({ target: appSetting.key, set: { value: text } });
  }
}

/** What an agent device says once of the projects taken from it (UC-60 step 5): which, and the changes lost with them. */
export function takenAwayText(taken: TakenAwayProjects): string {
  const names = taken.projects.map((project) => `“${project.name}”`);
  const which =
    names.length === 0
      ? 'A project was taken from this agent device'
      : `${names.length === 1 ? 'The project' : 'The projects'} ${names.join(', ')} ${names.length === 1 ? 'was' : 'were'} taken from this agent device`;
  const lost =
    taken.unsentChanges === 0
      ? ''
      : ` ${String(taken.unsentChanges)} ${taken.unsentChanges === 1 ? 'change' : 'changes'} not uploaded yet ${taken.unsentChanges === 1 ? 'was' : 'were'} lost with ${names.length === 1 ? 'it' : 'them'}.`;
  return `${which} by a full device: ${names.length === 1 ? 'its' : 'their'} items are no longer on it.${lost}`;
}
