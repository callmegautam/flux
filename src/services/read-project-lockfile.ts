import { readLockfile } from '../lockfile.js';
import type { Lockfile } from '../lockfile.js';
import { loadProject } from '../project.js';
import type { Project } from '../project.js';
import { FluxError } from '../utils/errors.js';

export const readProjectLockfile = async (): Promise<{
    project: Project;
    lockfile: Lockfile;
}> => {
    const project = await loadProject();
    const lockfile = await readLockfile(project.rootDir);
    if (!lockfile) {
        throw new FluxError('No flux-lock.json found. Run "flux install" first.', 'FLUX_NO_LOCKFILE');
    }
    return { project, lockfile };
};
