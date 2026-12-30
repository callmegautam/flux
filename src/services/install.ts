import semver from 'semver';
import { writePackageJson } from '../utils/fileSystem.js';
import { getErrorMessage } from '../utils/errors.js';
import logger from '../utils/logger.js';
import { ROOT_IMPORTER, parseSpecifier } from '../resolver/resolve.js';
import type { ResolutionGraph } from '../resolver/resolve.js';
import { allDependencies, loadProject } from '../project.js';
import { runProjectScripts } from '../scripts/lifecycle.js';
import { syncProject } from './sync.js';

export interface InstallOptions {
    isFlux?: boolean;
    projectDir?: string;
    offline?: boolean;
    dev?: boolean;
    ignoreScripts?: boolean;
}

const preferredRange = (requested: string, version: string): string => {
    if (requested === 'latest' || requested === '*' || requested === '') return `^${version}`;
    return requested;
};

export const install = async (
    packageName: string | null,
    customVersion: string | null = null,
    isFluxOrOptions: boolean | InstallOptions = false
): Promise<void> => {
    const options: InstallOptions =
        typeof isFluxOrOptions === 'boolean' ? { isFlux: isFluxOrOptions } : isFluxOrOptions;

    try {
        const project = await loadProject(options.projectDir ?? process.cwd());
        const { manifest } = project.current;
        const { dependencies, devDependencies } = manifest;

        let requestedName: string | null = null;

        if (packageName !== null) {
            const parsed = parseSpecifier(packageName);
            requestedName = parsed.name;
            const range = customVersion ?? parsed.range;
            if (options.dev) devDependencies[parsed.name] = range;
            else dependencies[parsed.name] = range;
        }

        const hasDependencies = project.importers.some(
            (importer) => Object.keys(allDependencies(importer.manifest)).length > 0
        );

        if (!hasDependencies && project.importers.length === 1) {
            if (!options.ignoreScripts) {
                await runProjectScripts(project.rootDir, project.rootDir, manifest, [
                    'preinstall',
                    'install',
                    'postinstall',
                    'prepare',
                ]);
            }
            logger.info('No dependencies found in package.json. Nothing to install.');
            return;
        }

        const saveRequested = async (name: string, graph: ResolutionGraph): Promise<void> => {
            const target = options.dev ? devDependencies : dependencies;
            const { path: importerPath } = project.current;
            const roots =
                importerPath === ROOT_IMPORTER ? graph.roots : graph.workspaces?.[importerPath];
            const rootId = roots?.[name];
            const linkedPath = graph.links?.[importerPath]?.[name];
            const version =
                (rootId ? graph.packages.get(rootId)?.version : undefined) ??
                project.importers.find((importer) => importer.path === linkedPath)?.manifest.version;

            if (version) {
                target[name] = preferredRange(target[name] ?? 'latest', version);
                logger.success(`Package ${name}@${version} installed successfully.`);
            }
            await writePackageJson(manifest, project.current.dir);
        };

        const { graph, imported } = await syncProject(project, {
            offline: options.offline,
            useFluxRegistry: options.isFlux,
            ignoreScripts: options.ignoreScripts,
            shouldResolve: requestedName !== null,
            runsProjectScripts: requestedName === null,
            beforeSave:
                requestedName === null
                    ? undefined
                    : (resolved) => saveRequested(requestedName, resolved),
        });

        if (requestedName === null) {
            logger.success(
                `Installed ${graph.packages.size} package(s) (${imported} newly linked from store).`
            );
        }
    } catch (error) {
        logger.error(`Error while installing package: ${getErrorMessage(error)}`);
        process.exit(1);
    }
};

export const satisfies = (version: string, range: string): boolean =>
    semver.satisfies(version, range, { loose: true, includePrerelease: range.includes('-') });
