import fs from 'fs';
import path from 'path';
import { ROOT_IMPORTER, resolve } from '../resolver/resolve.js';
import type { ResolutionGraph, RootRequest } from '../resolver/resolve.js';
import { materialize } from '../store/materialize.js';
import { linkGraph } from '../store/linker.js';
import {
    buildLockfile,
    graphFromLockfile,
    isLockfileCurrent,
    readLockfile,
    writeLockfile,
} from '../lockfile.js';
import { allDependencies, workspaceLinks } from '../project.js';
import type { Project } from '../project.js';
import { planBuilds, runBuilds, runProjectScripts } from '../scripts/lifecycle.js';
import logger from '../utils/logger.js';

const PROJECT_EVENTS_BEFORE = ['preinstall'];
const PROJECT_EVENTS_AFTER = ['install', 'postinstall', 'prepare'];

export interface SyncOptions {
    offline?: boolean;
    useFluxRegistry?: boolean;
    ignoreScripts?: boolean;
    shouldResolve?: boolean;
    runsProjectScripts?: boolean;
    beforeSave?: (graph: ResolutionGraph) => Promise<void>;
}

export interface SyncResult {
    graph: ResolutionGraph;
    imported: number;
}

const rootRequests = (
    project: Project,
    links: Record<string, Record<string, string>>
): RootRequest[] =>
    project.importers.flatMap((importer) =>
        Object.entries(allDependencies(importer.manifest))
            .filter(([name]) => !links[importer.path]?.[name])
            .map(([name, range]) => ({ name, range, importer: importer.path }))
    );

// Members run after the workspaces they depend on.
const scriptOrder = (project: Project, links: Record<string, Record<string, string>>) => {
    const byPath = new Map(project.importers.map((importer) => [importer.path, importer]));
    const ordered = new Set<string>();
    const visiting = new Set<string>();

    const visit = (importerPath: string): void => {
        if (ordered.has(importerPath) || visiting.has(importerPath)) return;
        visiting.add(importerPath);
        Object.values(links[importerPath] ?? {}).forEach(visit);
        ordered.add(importerPath);
    };

    project.importers.filter(({ path: at }) => at !== ROOT_IMPORTER).forEach(({ path: at }) => visit(at));
    ordered.delete(ROOT_IMPORTER);

    return [...ordered, ROOT_IMPORTER].flatMap((at) => byPath.get(at) ?? []);
};

export const syncProject = async (
    project: Project,
    options: SyncOptions = {}
): Promise<SyncResult> => {
    const { rootDir, root, importers } = project;
    const dependencies = root.manifest.dependencies;
    const devDependencies = root.manifest.devDependencies;
    const members = Object.fromEntries(
        importers
            .filter((importer) => importer !== root)
            .map(({ path: at, manifest }) => [
                at,
                {
                    dependencies: manifest.dependencies,
                    devDependencies: manifest.devDependencies,
                },
            ])
    );
    const links = workspaceLinks(project);
    const requests = rootRequests(project, links);

    if (importers.length === 1 && requests.length === 0) {
        await fs.promises.rm(path.join(rootDir, 'node_modules'), { recursive: true, force: true });
        await writeLockfile(
            rootDir,
            buildLockfile({ roots: {}, packages: new Map() }, dependencies, devDependencies)
        );
        return { graph: { roots: {}, packages: new Map() }, imported: 0 };
    }

    const lockfile = await readLockfile(rootDir);
    const reusable =
        !options.shouldResolve &&
        lockfile !== null &&
        isLockfileCurrent(lockfile, dependencies, devDependencies, members, links);

    const graph = reusable
        ? graphFromLockfile(lockfile)
        : await resolve(requests, { offline: options.offline });
    graph.links = links;

    if (reusable) logger.info('Using flux-lock.json (resolution skipped).');

    await materialize(graph, { useFluxRegistry: options.useFluxRegistry });

    const scripted = options.runsProjectScripts && !options.ignoreScripts;
    const order = scriptOrder(project, links);

    if (scripted) {
        for (const { dir, manifest } of order) {
            await runProjectScripts(rootDir, dir, manifest, PROJECT_EVENTS_BEFORE);
        }
    }

    const allowed = new Set(root.manifest.flux?.onlyBuiltDependencies ?? []);
    const plan = options.ignoreScripts ? null : await planBuilds(graph, allowed);

    const { imported } = await linkGraph(rootDir, graph, {
        copy: new Set(plan?.builds.keys()),
        beforeBins: plan ? () => runBuilds(rootDir, graph, plan) : undefined,
    });

    if (scripted) {
        for (const { dir, manifest } of order) {
            await runProjectScripts(rootDir, dir, manifest, PROJECT_EVENTS_AFTER);
        }
    }

    await options.beforeSave?.(graph);
    await writeLockfile(rootDir, buildLockfile(graph, dependencies, devDependencies, members));

    if (plan && plan.skipped.length > 0) {
        logger.warning(
            `Skipped install scripts of: ${plan.skipped.join(', ')}. To run them, add the names to flux.onlyBuiltDependencies in ${path.join(rootDir, 'package.json')}.`
        );
    }

    return { graph, imported };
};
