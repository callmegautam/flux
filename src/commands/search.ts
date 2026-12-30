import type { CommandModule } from 'yargs';
import { search } from '../index.js';

interface SearchArgs {
    query: string;
    limit: number;
    json: boolean;
}

const command: CommandModule<object, SearchArgs> = {
    command: 'search <query>',
    describe: 'Search the npm registry',
    builder: (yargs) =>
        yargs
            .positional('query', { type: 'string', demandOption: true })
            .option('limit', { type: 'number', description: 'Maximum results', default: 20 })
            .option('json', { type: 'boolean', description: 'Print as JSON', default: false }),
    handler: async (argv) => {
        await search(argv.query, { limit: argv.limit, isJson: argv.json });
    },
};

export default command;
