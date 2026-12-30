import type { CommandModule } from 'yargs';
import { audit } from '../index.js';
import { SEVERITIES } from '../services/audit.js';
import type { Severity } from '../services/audit.js';

interface AuditArgs {
    'audit-level': Severity;
    prod: boolean;
    json: boolean;
}

const command: CommandModule<object, AuditArgs> = {
    command: 'audit',
    describe: 'Check installed packages against npm security advisories',
    builder: (yargs) =>
        yargs
            .option('audit-level', {
                choices: SEVERITIES,
                description: 'Exit with code 1 at or above this severity',
                default: 'low' as Severity,
            })
            .option('prod', {
                type: 'boolean',
                description: 'Skip devDependencies',
                default: false,
            })
            .option('json', { type: 'boolean', description: 'Print as JSON', default: false }),
    handler: async (argv) => {
        await audit({
            level: argv['audit-level'],
            isProduction: argv.prod,
            isJson: argv.json,
        });
    },
};

export default command;
