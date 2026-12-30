import fs from 'fs';
import path from 'path';
import { config } from './config.js';
import { writeFileAtomic } from './store/atomic.js';
import type { ResolutionGraph, ResolvedPackage } from './resolver/resolve.js';
import type { PackageBin } from './types/npm.js';

export const LOCKFILE_VERSION = 1;

export interface LockfileEntry {
    resolution: { tarball: string; integrity: string };
    dependencies?: Record<string, string>;
    bin?: PackageBin;
    optional?: boolean;
}

export interface ImporterSpecs {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
}

export interface LockfileImporter extends ImporterSpecs {
    resolved?: Record<string, string>;
    links?: Record<string, string>;
}

export interface Lockfile {
    lockfileVersion: number;
    importers: { '.': LockfileImporter; [path: string]: LockfileImporter };
    roots: Record<string, string>;
    packages: Record<string, LockfileEntry>;
}

export const lockfilePath = (projectDir: string): string =>
    path.join(projectDir, config.lockfileName);

export const readLockfile = async (projectDir: string): Promise<Lockfile | null> => {
    try {
        const raw = await fs.promises.readFile(lockfilePath(projectDir), 'utf8');
        const parsed = JSON.parse(raw) as Lockfile;
        if (parsed.lockfileVersion !== LOCKFILE_VERSION) return null;
        if (!parsed.packages || !parsed.roots || !parsed.importers?.['.']) return null;
        return parsed;
    } catch {
        return null;
    }
};

export const buildLockfile = (
    graph: ResolutionGraph,
    dependencies: Record<string, string>,
    devDependencies: Record<string, string>,
    members: Record<string, ImporterSpecs> = {}
): Lockfile => {
    const packages: Record<string, LockfileEntry> = {};

    for (const id of [...graph.packages.keys()].sort()) {
        const pkg = graph.packages.get(id) as ResolvedPackage;
        const entry: LockfileEntry = {
            resolution: { tarball: pkg.tarball, integrity: pkg.integrity },
        };
        if (Object.keys(pkg.dependencies).length > 0) {
            entry.dependencies = Object.fromEntries(
                Object.entries(pkg.dependencies).sort(([a], [b]) => a.localeCompare(b))
            );
        }
        if (pkg.bin !== undefined) entry.bin = pkg.bin;
        if (pkg.optional) entry.optional = true;
        packages[id] = entry;
    }

    const sortRecord = (record: Record<string, string>): Record<string, string> =>
        Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));

    const importer = (
        at: string,
        specs: ImporterSpecs,
        resolved?: Record<string, string>
    ): LockfileImporter => {
        const links = graph.links?.[at];
        return {
            dependencies: sortRecord(specs.dependencies),
            devDependencies: sortRecord(specs.devDependencies),
            ...(resolved ? { resolved: sortRecord(resolved) } : {}),
            ...(links ? { links: sortRecord(links) } : {}),
        };
    };

    const workspaceImporters = Object.entries(members)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([at, specs]) => [at, importer(at, specs, graph.workspaces?.[at] ?? {})]);

    return {
        lockfileVersion: LOCKFILE_VERSION,
        importers: {
            '.': importer('.', { dependencies, devDependencies }),
            ...Object.fromEntries(workspaceImporters),
        },
        roots: sortRecord(graph.roots),
        packages,
    };
};

export const writeLockfile = async (projectDir: string, lockfile: Lockfile): Promise<void> => {
    await writeFileAtomic(lockfilePath(projectDir), `${JSON.stringify(lockfile, null, 2)}\n`);
};

const sameRecord = (a: Record<string, string>, b: Record<string, string>): boolean => {
    const aKeys = Object.keys(a).sort();
    const bKeys = Object.keys(b).sort();
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((key, index) => bKeys[index] === key && a[key] === b[key]);
};

export const isLockfileCurrent = (
    lockfile: Lockfile,
    dependencies: Record<string, string>,
    devDependencies: Record<string, string>,
    members: Record<string, ImporterSpecs> = {},
    links: Record<string, Record<string, string>> = {}
): boolean => {
    const wanted: Record<string, ImporterSpecs> = {
        '.': { dependencies, devDependencies },
        ...members,
    };
    if (Object.keys(lockfile.importers).length !== Object.keys(wanted).length) return false;

    for (const [at, specs] of Object.entries(wanted)) {
        const importer = lockfile.importers[at];
        if (!importer) return false;
        if (!sameRecord(importer.dependencies, specs.dependencies)) return false;
        if (!sameRecord(importer.devDependencies ?? {}, specs.devDependencies)) return false;
        if (!sameRecord(importer.links ?? {}, links[at] ?? {})) return false;
    }

    const rootIds = [
        ...Object.values(lockfile.roots),
        ...Object.values(lockfile.importers).flatMap((importer) =>
            Object.values(importer.resolved ?? {})
        ),
    ];
    if (rootIds.some((id) => !lockfile.packages[id])) return false;

    for (const entry of Object.values(lockfile.packages)) {
        for (const depId of Object.values(entry.dependencies ?? {})) {
            if (!lockfile.packages[depId]) return false;
        }
    }

    return true;
};

export const graphFromLockfile = (lockfile: Lockfile): ResolutionGraph => {
    const packages = new Map<string, ResolvedPackage>();

    for (const [id, entry] of Object.entries(lockfile.packages)) {
        const separator = id.lastIndexOf('@');
        const name = id.slice(0, separator);
        const version = id.slice(separator + 1);

        packages.set(id, {
            id,
            name,
            version,
            tarball: entry.resolution.tarball,
            integrity: entry.resolution.integrity,
            bin: entry.bin,
            dependencies: { ...(entry.dependencies ?? {}) },
            optional: entry.optional ?? false,
        });
    }

    const workspaces: Record<string, Record<string, string>> = {};
    const links: Record<string, Record<string, string>> = {};

    for (const [at, importer] of Object.entries(lockfile.importers)) {
        if (importer.resolved) workspaces[at] = { ...importer.resolved };
        if (importer.links) links[at] = { ...importer.links };
    }

    return { roots: { ...lockfile.roots }, packages, workspaces, links };
};
