import fs from 'fs';
import path from 'path';
import semver from 'semver';
import { ROOT_IMPORTER } from './resolver/resolve.js';
import { readPackageJson } from './utils/fileSystem.js';
import { FluxError } from './utils/errors.js';
import type { PackageJson } from './types/package-json.js';

export interface Importer {
    path: string;
    dir: string;
    manifest: PackageJson;
}

export interface Project {
    rootDir: string;
    root: Importer;
    current: Importer;
    importers: Importer[];
}

const WORKSPACE_PROTOCOL = 'workspace:';

const childDirs = async (dir: string): Promise<string[]> => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .filter((name) => name !== 'node_modules' && !name.startsWith('.'));
};

const segmentPattern = (segment: string): RegExp =>
    new RegExp(`^${segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

const expand = async (dir: string, segments: string[]): Promise<string[]> => {
    const [segment, ...rest] = segments;
    if (segment === undefined) return [dir];
    if (segment === '' || segment === '.') return expand(dir, rest);

    if (segment === '**') {
        const deeper = await Promise.all(
            (await childDirs(dir)).map((name) => expand(path.join(dir, name), segments))
        );
        return [...(await expand(dir, rest)), ...deeper.flat()];
    }

    if (!segment.includes('*')) return expand(path.join(dir, segment), rest);

    const pattern = segmentPattern(segment);
    const names = (await childDirs(dir)).filter((name) => pattern.test(name));
    return (await Promise.all(names.map((name) => expand(path.join(dir, name), rest)))).flat();
};

export const findWorkspaceDirs = async (
    rootDir: string,
    manifest: PackageJson
): Promise<string[]> => {
    const { workspaces } = manifest;
    const patterns = Array.isArray(workspaces) ? workspaces : (workspaces?.packages ?? []);
    const included = new Set<string>();
    const excluded = new Set<string>();

    for (const pattern of patterns) {
        const isExclusion = pattern.startsWith('!');
        const dirs = await expand(rootDir, pattern.slice(isExclusion ? 1 : 0).split('/'));
        for (const dir of dirs) (isExclusion ? excluded : included).add(dir);
    }

    return [...included]
        .filter((dir) => dir !== rootDir && !excluded.has(dir))
        .filter((dir) => fs.existsSync(path.join(dir, 'package.json')))
        .sort();
};

const relativePath = (rootDir: string, dir: string): string =>
    path.relative(rootDir, dir).split(path.sep).join('/');

// Unrelated parent directories may hold broken manifests, so this never fails.
const peekManifest = async (dir: string): Promise<PackageJson | null> => {
    try {
        const raw = await fs.promises.readFile(path.join(dir, 'package.json'), 'utf8');
        return JSON.parse(raw) as PackageJson;
    } catch {
        return null;
    }
};

const findRoot = async (
    startDir: string
): Promise<{ rootDir: string; memberDirs: string[] }> => {
    for (let dir = startDir; ; dir = path.dirname(dir)) {
        if (fs.existsSync(path.join(dir, 'package.json'))) {
            const manifest = await peekManifest(dir);
            if (manifest?.workspaces) {
                const memberDirs = await findWorkspaceDirs(dir, manifest);
                if (dir === startDir || memberDirs.includes(startDir)) {
                    return { rootDir: dir, memberDirs };
                }
            }
        }
        if (dir === path.dirname(dir)) return { rootDir: startDir, memberDirs: [] };
    }
};

export const loadProject = async (startDir: string = process.cwd()): Promise<Project> => {
    const currentDir = path.resolve(startDir);
    const { rootDir, memberDirs } = await findRoot(currentDir);

    const importers = await Promise.all(
        [rootDir, ...memberDirs].map(async (dir) => ({
            path: relativePath(rootDir, dir) || ROOT_IMPORTER,
            dir,
            manifest: await readPackageJson(dir),
        }))
    );

    const root = importers[0] as Importer;
    const current = importers.find((importer) => importer.dir === currentDir) ?? root;

    return { rootDir, root, current, importers };
};

export const allDependencies = (manifest: PackageJson): Record<string, string> => ({
    ...manifest.devDependencies,
    ...manifest.dependencies,
});

const isSatisfiedBy = (version: string | undefined, range: string): boolean =>
    range === '*' ||
    range === 'latest' ||
    (version !== undefined && semver.satisfies(version, range, { loose: true }));

export const workspaceLinks = (project: Project): Record<string, Record<string, string>> => {
    const members = new Map(
        project.importers.flatMap((importer) =>
            importer.path !== ROOT_IMPORTER && importer.manifest.name
                ? [[importer.manifest.name, importer] as const]
                : []
        )
    );
    const links: Record<string, Record<string, string>> = {};

    for (const importer of project.importers) {
        for (const [name, range] of Object.entries(allDependencies(importer.manifest))) {
            const member = members.get(name);
            const usesProtocol = range.startsWith(WORKSPACE_PROTOCOL);

            if (!member) {
                if (!usesProtocol) continue;
                throw new FluxError(`No workspace named '${name}'.`, 'FLUX_NO_WORKSPACE');
            }
            if (!usesProtocol && !isSatisfiedBy(member.manifest.version, range)) continue;

            (links[importer.path] ??= {})[name] = member.path;
        }
    }

    return links;
};
