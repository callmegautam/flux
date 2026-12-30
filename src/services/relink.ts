import { loadProject } from '../project.js';
import { syncProject } from './sync.js';
import type { SyncOptions } from './sync.js';

export const relinkProject = async (
    projectDir: string = process.cwd(),
    options: SyncOptions = {}
): Promise<void> => {
    await syncProject(await loadProject(projectDir), options);
};
