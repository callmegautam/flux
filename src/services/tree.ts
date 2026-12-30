import path from 'path';
import { buildTree, findPaths, renderTree } from '../graph/tree.js';
import { getErrorMessage } from '../utils/errors.js';
import logger from '../utils/logger.js';
import { readProjectLockfile } from './read-project-lockfile.js';

export const tree = async (options: { depth?: number; isJson?: boolean }): Promise<void> => {
    try {
        const { project, lockfile } = await readProjectLockfile();
        const depth = options.depth ?? (options.isJson ? Infinity : undefined);
        const importers = buildTree(lockfile, depth);

        if (options.isJson) {
            console.log(JSON.stringify(importers, null, 2));
            return;
        }

        for (const importer of importers) {
            const manifest = project.importers.find(({ path: at }) => at === importer.path)?.manifest;
            console.log(manifest?.name ?? path.basename(path.resolve(project.rootDir, importer.path)));
            renderTree(importer.dependencies).forEach((line) => console.log(line));
        }
    } catch (error) {
        logger.error(getErrorMessage(error));
        process.exit(1);
    }
};

export const why = async (name: string, options: { isJson?: boolean } = {}): Promise<void> => {
    try {
        const { lockfile } = await readProjectLockfile();
        const paths = findPaths(lockfile, name);

        if (options.isJson) {
            console.log(JSON.stringify(paths, null, 2));
            return;
        }
        if (paths.length === 0) {
            logger.info(`${name} is not installed.`);
            return;
        }
        for (const { importer, chain } of paths) {
            console.log([importer, ...chain].join(' > '));
        }
    } catch (error) {
        logger.error(getErrorMessage(error));
        process.exit(1);
    }
};
