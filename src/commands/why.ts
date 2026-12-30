import type { CommandModule } from 'yargs';
import { why } from '../index.js';

interface WhyArgs {
    package: string;
    json: boolean;
}

const command: CommandModule<object, WhyArgs> = {
    command: 'why <package>',
    describe: 'Explain why a package is installed',
    builder: (yargs) =>
        yargs
            .positional('package', { type: 'string', demandOption: true })
            .option('json', { type: 'boolean', description: 'Print as JSON', default: false }),
    handler: async (argv) => {
        await why(argv.package, { isJson: argv.json });
    },
};

export default command;
