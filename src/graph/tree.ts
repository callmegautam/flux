import { ROOT_IMPORTER } from '../resolver/resolve.js';
import type { Lockfile } from '../lockfile.js';

export interface TreeNode {
    name: string;
    version: string;
    isDeduped?: boolean;
    dependencies?: TreeNode[];
}

export interface ImporterTree {
    path: string;
    dependencies: TreeNode[];
}

export interface DependencyPath {
    importer: string;
    chain: string[];
}

const MAX_PATHS = 200;

export const splitId = (id: string): { name: string; version: string } => {
    const separator = id.lastIndexOf('@');
    return { name: id.slice(0, separator), version: id.slice(separator + 1) };
};

export const importerRoots = (lockfile: Lockfile, importer: string): Record<string, string> =>
    importer === ROOT_IMPORTER ? lockfile.roots : (lockfile.importers[importer]?.resolved ?? {});

const sortedEntries = (record: Record<string, string>): Array<[string, string]> =>
    Object.entries(record).sort(([a], [b]) => a.localeCompare(b));

export const buildTree = (lockfile: Lockfile, depth = Infinity): ImporterTree[] => {
    const printed = new Set<string>();

    const node = (name: string, id: string, level: number): TreeNode => {
        const result: TreeNode = { name, version: splitId(id).version };
        const children = sortedEntries(lockfile.packages[id]?.dependencies ?? {});
        if (children.length === 0 || level >= depth) return result;
        if (printed.has(id)) return { ...result, isDeduped: true };

        printed.add(id);
        result.dependencies = children.map(([child, childId]) => node(child, childId, level + 1));
        return result;
    };

    return Object.keys(lockfile.importers).map((importer) => {
        const links = sortedEntries(lockfile.importers[importer]?.links ?? {}).map(
            ([name, target]) => ({ name, version: `link:${target}` })
        );
        const registry = sortedEntries(importerRoots(lockfile, importer)).map(([name, id]) =>
            node(name, id, 0)
        );
        return {
            path: importer,
            dependencies: [...registry, ...links].sort((a, b) => a.name.localeCompare(b.name)),
        };
    });
};

export const renderTree = (nodes: TreeNode[], prefix = ''): string[] =>
    nodes.flatMap((node, index) => {
        const isLast = index === nodes.length - 1;
        const version = node.version.startsWith('link:') ? ` ${node.version}` : `@${node.version}`;
        const line = `${prefix}${isLast ? '└── ' : '├── '}${node.name}${version}${node.isDeduped ? ' (deduped)' : ''}`;
        const childPrefix = `${prefix}${isLast ? '    ' : '│   '}`;
        return [line, ...renderTree(node.dependencies ?? [], childPrefix)];
    });

const idsReaching = (lockfile: Lockfile, targetName: string): Set<string> => {
    const dependents = new Map<string, string[]>();
    for (const [id, entry] of Object.entries(lockfile.packages)) {
        for (const depId of Object.values(entry.dependencies ?? {})) {
            dependents.set(depId, [...(dependents.get(depId) ?? []), id]);
        }
    }

    const reaching = new Set(
        Object.keys(lockfile.packages).filter((id) => splitId(id).name === targetName)
    );
    for (const id of reaching) {
        for (const dependent of dependents.get(id) ?? []) reaching.add(dependent);
    }
    return reaching;
};

export const findPaths = (
    lockfile: Lockfile,
    targetName: string,
    limit = MAX_PATHS
): DependencyPath[] => {
    const reaching = idsReaching(lockfile, targetName);
    const paths: DependencyPath[] = [];

    const walk = (importer: string, id: string, chain: string[]): void => {
        if (paths.length >= limit || chain.includes(id) || !reaching.has(id)) return;
        const next = [...chain, id];
        if (splitId(id).name === targetName) paths.push({ importer, chain: next });
        for (const [, depId] of sortedEntries(lockfile.packages[id]?.dependencies ?? {})) {
            walk(importer, depId, next);
        }
    };

    for (const importer of Object.keys(lockfile.importers)) {
        for (const [, id] of sortedEntries(importerRoots(lockfile, importer))) {
            walk(importer, id, []);
        }
    }

    return paths;
};
