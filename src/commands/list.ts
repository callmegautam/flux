import type { CommandModule } from 'yargs';
import { list, tree } from '../index.js';

interface ListArgs {
    tree: boolean;
    depth: number | undefined;
    json: boolean;
}

const command: CommandModule<object, ListArgs> = {
    command: 'list',
    describe: 'List installed packages',
    aliases: ['ls', 'show'],
    builder: (yargs) =>
        yargs
            .option('tree', {
                type: 'boolean',
                description: 'Show the dependency tree from the lockfile',
                default: false,
            })
            .option('depth', {
                type: 'number',
                description: 'Tree depth, 0 shows direct dependencies only',
            })
            .option('json', { type: 'boolean', description: 'Print as JSON', default: false }),
    handler: async (argv) => {
        if (argv.tree || argv.depth !== undefined || argv.json) {
            await tree({ depth: argv.depth, isJson: argv.json });
            return;
        }
        await list();
    },
};

export default command;
