import chalk from 'chalk';

type Log = (message: string) => void;

const logger: Record<'info' | 'success' | 'warning' | 'error' | 'package', Log> = {
    info: (message) => console.log(chalk.blue('[INFO]'), message),
    success: (message) => console.log(chalk.green('[SUCCESS]'), message),
    warning: (message) => console.error(chalk.yellow('[WARNING]'), message),
    error: (message) => console.error(chalk.red('[ERROR]'), message),
    package: (message) =>
        console.error(chalk.magentaBright('[PACKAGE]'), message),
};

export default logger;
