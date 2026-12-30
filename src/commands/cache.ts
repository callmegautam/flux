import type { CommandModule } from 'yargs';
import { cacheClean, cacheDir, cacheInfo, cachePrune } from '../index.js';

interface CacheArgs {
    action: string;
    metadata: boolean;
    tarballs: boolean;
    packages: boolean;
    all: boolean;
    'dry-run': boolean;
}

const command: CommandModule<object, CacheArgs> = {
    command: 'cache <action>',
    describe: 'Inspect or clean the flux store (clean | dir | info | prune)',
    builder: (yargs) =>
        yargs
            .positional('action', {
                describe: 'clean, dir, info or prune',
                type: 'string',
                choices: ['clean', 'dir', 'info', 'prune'],
                demandOption: true,
            })
            .option('metadata', { type: 'boolean', default: false, describe: 'Clean cached registry metadata' })
            .option('tarballs', { type: 'boolean', default: false, describe: 'Clean cached tarballs' })
            .option('packages', { type: 'boolean', default: false, describe: 'Clean the extracted package store' })
            .option('all', { type: 'boolean', default: false, describe: 'Clean every cache layer' })
            .option('dry-run', {
                type: 'boolean',
                default: false,
                describe: 'With prune, only list what would be removed',
            }) as never,
    handler: async (argv) => {
        if (argv.action === 'dir') {
            cacheDir();
            return;
        }
        if (argv.action === 'info') {
            await cacheInfo();
            return;
        }
        if (argv.action === 'prune') {
            await cachePrune({ isDryRun: argv['dry-run'] });
            return;
        }
        await cacheClean({
            metadata: argv.metadata,
            tarballs: argv.tarballs,
            packages: argv.packages,
            all: argv.all,
        });
    },
};

export default command;
