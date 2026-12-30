import fs from 'fs';
import path from 'path';
import { checkIfPackageExists } from '../utils/packageJson.js';
import { getErrorMessage } from '../utils/errors.js';
import { unlinkRoot } from '../store/linker.js';
import { relinkProject } from './relink.js';
import logger from '../utils/logger.js';
import { loadProject } from '../project.js';

export const reinstall = async (
    packageName: string | null,
    options: { ignoreScripts?: boolean } = {}
): Promise<void> => {
    try {
        const projectDir = process.cwd();

        if (packageName === null) {
            await checkIfPackageExists();
            logger.info('Reinstalling all packages...');
            const { importers } = await loadProject(projectDir);
            for (const { dir } of importers) {
                await fs.promises.rm(path.join(dir, 'node_modules'), {
                    recursive: true,
                    force: true,
                });
            }
            await relinkProject(projectDir, options);
            logger.success('All packages reinstalled successfully.');
            return;
        }

        await checkIfPackageExists(packageName);
        logger.info(`Reinstalling ${packageName}...`);

        await unlinkRoot(projectDir, packageName);
        await relinkProject(projectDir, options);
        logger.success(`${packageName} reinstalled successfully.`);
    } catch (error) {
        logger.error(`Error while reinstalling package: ${getErrorMessage(error)}`);
        process.exit(1);
    }
};
