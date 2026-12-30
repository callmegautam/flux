import { pruneStore } from '../store/prune.js';
import { getErrorMessage } from '../utils/errors.js';
import logger from '../utils/logger.js';
import { human } from './cache.js';

export const cachePrune = async (options: { isDryRun?: boolean } = {}): Promise<void> => {
    try {
        const report = await pruneStore(options);

        if (options.isDryRun) {
            report.packages.forEach((name) => logger.package(name));
        }
        if (report.keptCopies > 0) {
            logger.info(
                `Kept ${report.keptCopies} package(s) that were copied into a project, since their use cannot be detected.`
            );
        }

        const verb = options.isDryRun ? 'Would remove' : 'Removed';
        logger.success(
            `${verb} ${report.packages.length} package(s) and ${report.metadata} stale metadata file(s), ${human(report.freedBytes)}.`
        );
    } catch (error) {
        logger.error(`Error while pruning the store: ${getErrorMessage(error)}`);
        process.exit(1);
    }
};
