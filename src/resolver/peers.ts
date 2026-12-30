import semver from 'semver';
import { getErrorMessage } from '../utils/errors.js';
import logger from '../utils/logger.js';
import type { ResolvedPackage } from './resolve.js';

export interface PeerContext {
    packages: Map<string, ResolvedPackage>;
    rootMaps: Array<Record<string, string>>;
    install: (name: string, range: string) => Promise<string | null>;
    versionsOf: (name: string) => Promise<string[]>;
}

interface Want {
    pkg: ResolvedPackage;
    range: string;
}

const matches = (version: string, range: string): boolean =>
    semver.satisfies(version, range, { loose: true, includePrerelease: true });

const highest = (packages: ResolvedPackage[]): ResolvedPackage | undefined =>
    [...packages].sort((a, b) => semver.rcompare(a.version, b.version, true))[0];

const findProvider = (
    context: PeerContext,
    dependent: ResolvedPackage,
    name: string,
    range: string,
    isOptional: boolean
): ResolvedPackage | undefined => {
    const lookup = (ids: Array<string | undefined>): ResolvedPackage[] =>
        ids.flatMap((id) => (id ? (context.packages.get(id) ?? []) : []));

    const fromRoots = lookup(context.rootMaps.map((roots) => roots[name]));
    const fromParents = lookup(
        [...context.packages.values()]
            .filter((parent) => Object.values(parent.dependencies).includes(dependent.id))
            .map((parent) => parent.dependencies[name])
    );

    for (const provided of [fromRoots, fromParents]) {
        const best = highest(provided.filter((pkg) => matches(pkg.version, range))) ?? provided[0];
        if (best) return best;
    }

    if (isOptional) return undefined;

    return highest(
        [...context.packages.values()].filter(
            (pkg) => pkg.name === name && matches(pkg.version, range)
        )
    );
};

const sharedVersion = async (
    context: PeerContext,
    name: string,
    ranges: string[]
): Promise<string | undefined> => {
    if (ranges.length < 2) return undefined;

    const versions = await context.versionsOf(name);
    const shared = versions.filter((version) =>
        ranges.every((range) => semver.satisfies(version, range, { loose: true }))
    );
    return shared.sort((a, b) => semver.rcompare(a, b, true))[0];
};

const installMissing = async (
    context: PeerContext,
    name: string,
    wants: Want[]
): Promise<void> => {
    try {
        const ranges = [...new Set(wants.map((want) => want.range))];
        const shared = await sharedVersion(context, name, ranges);

        if (!shared && ranges.length > 1) {
            const wanted = wants.map((want) => `${want.pkg.id} wants ${want.range}`).join(', ');
            logger.warning(`Conflicting peer ranges for ${name}: ${wanted}.`);
        }

        for (const want of wants) {
            const id = await context.install(name, shared ?? want.range);
            if (id) want.pkg.dependencies[name] = id;
        }
    } catch (error) {
        logger.warning(`Could not install peer dependency ${name}: ${getErrorMessage(error)}`);
    }
};

export const resolvePeers = async (context: PeerContext): Promise<void> => {
    const handled = new Set<string>();

    for (;;) {
        const batch = [...context.packages.values()]
            .filter((pkg) => pkg.peers && !handled.has(pkg.id))
            .sort((a, b) => a.id.localeCompare(b.id));
        if (batch.length === 0) return;

        const missing = new Map<string, Want[]>();

        for (const pkg of batch) {
            handled.add(pkg.id);

            for (const [name, { range, optional }] of Object.entries(pkg.peers ?? {})) {
                const provider = findProvider(context, pkg, name, range, optional);

                if (provider) {
                    pkg.dependencies[name] = provider.id;
                    if (!matches(provider.version, range)) {
                        logger.warning(
                            `${pkg.id} wants peer ${name}@${range} but found ${provider.version}.`
                        );
                    }
                } else if (!optional) {
                    missing.set(name, [...(missing.get(name) ?? []), { pkg, range }]);
                }
            }
        }

        for (const [name, wants] of [...missing].sort(([a], [b]) => a.localeCompare(b))) {
            await installMissing(context, name, wants);
        }
    }
};
