import fs from 'fs';
import path from 'path';
import { config } from '../config.js';
import { markCopied, packagePath } from './packages.js';
import { pathExists } from './atomic.js';
import { errorCode, getErrorMessage } from '../utils/errors.js';
import { mapLimit } from '../utils/limit.js';
import { ROOT_IMPORTER } from '../resolver/resolve.js';
import type { ResolutionGraph, ResolvedPackage } from '../resolver/resolve.js';
import type { PackageBin } from '../types/npm.js';
import logger from '../utils/logger.js';

const isWindows = process.platform === 'win32';
const DIR_LINK_TYPE = isWindows ? 'junction' : 'dir';

let copyFallback = false;

export const resetLinkStrategy = (): void => {
    copyFallback = false;
};

const virtualDirName = (id: string): string => id.replace(/\//g, '+');

export const virtualPackageDir = (nodeModules: string, pkg: ResolvedPackage): string =>
    path.join(nodeModules, config.virtualStoreDir, virtualDirName(pkg.id), 'node_modules', pkg.name);

export const builtMarkerPath = (nodeModules: string, pkg: ResolvedPackage): string =>
    path.join(nodeModules, config.virtualStoreDir, virtualDirName(pkg.id), '.built');

export const virtualNodeModules = (nodeModules: string, pkg: ResolvedPackage): string =>
    path.join(nodeModules, config.virtualStoreDir, virtualDirName(pkg.id), 'node_modules');

const linkFile = async (source: string, target: string, isCopy: boolean): Promise<void> => {
    if (!isCopy && !copyFallback) {
        try {
            await fs.promises.link(source, target);
            return;
        } catch (error) {
            const code = errorCode(error);
            if (code === 'EEXIST') return;
            if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EMLINK' && code !== 'ENOSYS') {
                throw error;
            }
            copyFallback = true;
        }
    }

    await fs.promises.copyFile(source, target, fs.constants.COPYFILE_FICLONE);
};

export const importPackage = async (
    storeDir: string,
    targetDir: string,
    isCopy = false
): Promise<void> => {
    const entries = await fs.promises.readdir(storeDir, { withFileTypes: true });
    await fs.promises.mkdir(targetDir, { recursive: true });

    await mapLimit(entries, config.fsConcurrency, async (entry) => {
        const source = path.join(storeDir, entry.name);
        const target = path.join(targetDir, entry.name);

        if (entry.isDirectory()) {
            await importPackage(source, target, isCopy);
            return;
        }

        if (entry.isSymbolicLink()) {
            const link = await fs.promises.readlink(source);
            await fs.promises.symlink(link, target).catch((error: unknown) => {
                if (errorCode(error) !== 'EEXIST') throw error;
            });
            return;
        }

        if (entry.isFile()) await linkFile(source, target, isCopy);
    });
};

const symlinkIfNeeded = async (
    target: string,
    linkPath: string,
    type: 'dir' | 'junction' | 'file'
): Promise<void> => {
    try {
        const current = await fs.promises.readlink(linkPath);
        if (path.resolve(path.dirname(linkPath), current) === path.resolve(path.dirname(linkPath), target)) {
            return;
        }
        await fs.promises.unlink(linkPath);
    } catch (error) {
        const code = errorCode(error);
        if (code === 'EINVAL' || code === 'EISDIR' || code === 'EPERM' || code === 'ENOTDIR') {
            await fs.promises.rm(linkPath, { recursive: true, force: true });
        } else if (code !== 'ENOENT') {
            throw error;
        }
    }

    await fs.promises.mkdir(path.dirname(linkPath), { recursive: true });

    try {
        await fs.promises.symlink(target, linkPath, type);
    } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
    }
};

const binEntries = (pkg: ResolvedPackage, bin: PackageBin | undefined): Array<[string, string]> => {
    if (!bin) return [];
    if (typeof bin === 'string') {
        const shortName = pkg.name.startsWith('@') ? (pkg.name.split('/')[1] ?? pkg.name) : pkg.name;
        return [[shortName, bin]];
    }
    return Object.entries(bin);
};

const readBinField = async (packageDir: string): Promise<PackageBin | undefined> => {
    try {
        const raw = await fs.promises.readFile(path.join(packageDir, 'package.json'), 'utf8');
        return (JSON.parse(raw) as { bin?: PackageBin }).bin;
    } catch {
        return undefined;
    }
};

const writeWindowsShim = async (binDir: string, name: string, target: string): Promise<void> => {
    const relative = path.relative(binDir, target).split(path.sep).join('\\');
    await fs.promises.writeFile(
        path.join(binDir, `${name}.cmd`),
        `@ECHO off\r\nSETLOCAL\r\nnode "%~dp0\\${relative}" %*\r\n`
    );
    await fs.promises.writeFile(
        path.join(binDir, `${name}.ps1`),
        `#!/usr/bin/env pwsh\nnode "$PSScriptRoot/${relative.split('\\').join('/')}" @args\n`
    );
};

export const linkBin = async (
    nodeModules: string,
    pkg: ResolvedPackage,
    packageDir: string
): Promise<void> => {
    const bin = pkg.bin ?? (await readBinField(packageDir));
    const entries = binEntries(pkg, bin);
    if (entries.length === 0) return;

    const binDir = path.join(nodeModules, '.bin');
    await fs.promises.mkdir(binDir, { recursive: true });

    for (const [name, relativeTarget] of entries) {
        const absoluteTarget = path.join(packageDir, relativeTarget);
        if (!(await pathExists(absoluteTarget))) continue;

        if (isWindows) {
            await writeWindowsShim(binDir, name, absoluteTarget);
            continue;
        }

        await symlinkIfNeeded(path.relative(binDir, absoluteTarget), path.join(binDir, name), 'file');
        await fs.promises.chmod(absoluteTarget, 0o755).catch(() => undefined);
    }
};

const prune = async (
    nodeModules: string,
    keep: ReadonlySet<string>
): Promise<void> => {
    let entries: fs.Dirent[];
    try {
        entries = await fs.promises.readdir(nodeModules, { withFileTypes: true });
    } catch {
        return;
    }

    for (const entry of entries) {
        if (entry.name === config.virtualStoreDir || entry.name === '.bin') continue;

        if (entry.name.startsWith('@')) {
            const scopeDir = path.join(nodeModules, entry.name);
            const scoped = await fs.promises.readdir(scopeDir).catch(() => []);
            for (const child of scoped) {
                if (keep.has(`${entry.name}/${child}`)) continue;
                await fs.promises.rm(path.join(scopeDir, child), { recursive: true, force: true });
            }
            const remaining = await fs.promises.readdir(scopeDir).catch(() => ['keep']);
            if (remaining.length === 0) await fs.promises.rm(scopeDir, { recursive: true, force: true });
            continue;
        }

        if (keep.has(entry.name)) continue;
        await fs.promises.rm(path.join(nodeModules, entry.name), { recursive: true, force: true });
    }
};

export interface LinkResult {
    imported: number;
    linked: number;
}

export interface LinkOptions {
    copy?: ReadonlySet<string>;
    beforeBins?: () => Promise<void>;
}

const pruneVirtualStore = async (nodeModules: string, graph: ResolutionGraph): Promise<void> => {
    const virtualStore = path.join(nodeModules, config.virtualStoreDir);
    const keep = new Set([...graph.packages.keys()].map(virtualDirName));

    for (const name of await fs.promises.readdir(virtualStore)) {
        if (keep.has(name)) continue;
        await fs.promises.rm(path.join(virtualStore, name), { recursive: true, force: true });
    }
};

const linkDirectory = async (linkPath: string, targetDir: string): Promise<void> =>
    symlinkIfNeeded(path.relative(path.dirname(linkPath), targetDir), linkPath, DIR_LINK_TYPE);

export const linkGraph = async (
    projectDir: string,
    graph: ResolutionGraph,
    options: LinkOptions = {}
): Promise<LinkResult> => {
    const nodeModules = path.join(projectDir, 'node_modules');
    await fs.promises.mkdir(path.join(nodeModules, config.virtualStoreDir), { recursive: true });

    const packages = [...graph.packages.values()];
    let imported = 0;

    await mapLimit(packages, config.fsConcurrency, async (pkg) => {
        const targetDir = virtualPackageDir(nodeModules, pkg);
        const isCopy = options.copy?.has(pkg.id) ?? false;
        const isReady = isCopy
            ? await pathExists(builtMarkerPath(nodeModules, pkg))
            : await pathExists(path.join(targetDir, 'package.json'));
        if (isReady) return;

        // A package about to be built must not share inodes with the store.
        if (isCopy) await fs.promises.rm(targetDir, { recursive: true, force: true });

        await importPackage(packagePath(pkg.integrity), targetDir, isCopy);
        if (isCopy || copyFallback) await markCopied(pkg.integrity);
        imported++;
    });

    await mapLimit(packages, config.fsConcurrency, async (pkg) => {
        const ownNodeModules = virtualNodeModules(nodeModules, pkg);

        for (const [depName, depId] of Object.entries(pkg.dependencies)) {
            const dep = graph.packages.get(depId);
            if (!dep) continue;

            await linkDirectory(
                path.join(ownNodeModules, ...depName.split('/')),
                virtualPackageDir(nodeModules, dep)
            );
        }
    });

    await pruneVirtualStore(nodeModules, graph);
    await options.beforeBins?.();

    const importers = new Set([
        ROOT_IMPORTER,
        ...Object.keys(graph.workspaces ?? {}),
        ...Object.keys(graph.links ?? {}),
    ]);
    let linked = 0;

    for (const importer of importers) {
        const importerModules = path.join(projectDir, importer, 'node_modules');
        const roots = importer === ROOT_IMPORTER ? graph.roots : (graph.workspaces?.[importer] ?? {});
        const targets: Array<[string, string, ResolvedPackage | undefined]> = [];

        for (const [name, id] of Object.entries(roots)) {
            const pkg = graph.packages.get(id);
            if (pkg) targets.push([name, virtualPackageDir(nodeModules, pkg), pkg]);
        }
        for (const [name, memberPath] of Object.entries(graph.links?.[importer] ?? {})) {
            targets.push([name, path.join(projectDir, memberPath), undefined]);
        }

        const names = new Set<string>();

        for (const [name, packageDir, pkg] of targets) {
            await linkDirectory(path.join(importerModules, ...name.split('/')), packageDir);
            names.add(name);

            const binSource = pkg ?? {
                id: name,
                name,
                version: '',
                tarball: '',
                integrity: '',
                dependencies: {},
                optional: false,
            };
            try {
                await linkBin(importerModules, binSource, packageDir);
            } catch (error) {
                logger.warning(`Could not link binaries for ${binSource.id}: ${getErrorMessage(error)}`);
            }
        }

        await prune(importerModules, names);
        linked += names.size;
    }

    return { imported, linked };
};

export const unlinkRoot = async (projectDir: string, name: string): Promise<void> => {
    const linkPath = path.join(projectDir, 'node_modules', ...name.split('/'));

    try {
        const stats = await fs.promises.lstat(linkPath);
        if (stats.isSymbolicLink()) {
            await fs.promises.unlink(linkPath);
            return;
        }
        await fs.promises.rm(linkPath, { recursive: true, force: true });
    } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
    }
};
