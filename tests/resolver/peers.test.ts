import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from '../../src/resolver/resolve.js';
import { buildLockfile, graphFromLockfile, isLockfileCurrent } from '../../src/lockfile.js';
import { clearMemo } from '../../src/cache/metadata.js';
import { fakeRegistry, withCacheDir } from '../helpers.js';
import type { FakePackage } from '../helpers.js';

const resolveWith = async (packages: FakePackage[], roots: Record<string, string>) => {
    clearMemo();
    const { fetcher } = fakeRegistry(packages);
    return resolve(
        Object.entries(roots).map(([name, range]) => ({ name, range })),
        { fetcher }
    );
};

const captureWarnings = async (fn: () => Promise<void>): Promise<string> => {
    const original = console.error;
    const lines: string[] = [];
    console.error = (...args: unknown[]) => lines.push(args.join(' '));
    try {
        await fn();
    } finally {
        console.error = original;
    }
    return lines.join('\n');
};

const react = [
    { name: 'react', version: '18.0.0' },
    { name: 'react', version: '19.0.0' },
];

test('a missing required peer is installed and recorded in the lockfile', async () => {
    await withCacheDir(async () => {
        const graph = await resolveWith(
            [{ name: 'ui', version: '1.0.0', peerDependencies: { react: '^18' } }, ...react],
            { ui: '*' }
        );

        assert.deepEqual(graph.packages.get('ui@1.0.0')?.dependencies, { react: 'react@18.0.0' });

        const lockfile = buildLockfile(graph, { ui: '*' }, {});
        assert.ok(isLockfileCurrent(lockfile, { ui: '*' }, {}));
        assert.deepEqual(graphFromLockfile(lockfile).packages.get('ui@1.0.0')?.dependencies, {
            react: 'react@18.0.0',
        });
    });
});

test('optional peers are not installed, but are linked when already present', async () => {
    await withCacheDir(async () => {
        const ui = {
            name: 'ui',
            version: '1.0.0',
            peerDependencies: { react: '^18' },
            peerDependenciesMeta: { react: { optional: true } },
        };

        const without = await resolveWith([ui, ...react], { ui: '*' });
        assert.equal(without.packages.size, 1);

        const withRoot = await resolveWith([ui, ...react], { ui: '*', react: '^18' });
        assert.deepEqual(withRoot.packages.get('ui@1.0.0')?.dependencies, {
            react: 'react@18.0.0',
        });
    });
});

test('the root version wins and a range mismatch only warns', async () => {
    await withCacheDir(async () => {
        let dependencies: Record<string, string> | undefined;

        const warnings = await captureWarnings(async () => {
            const graph = await resolveWith(
                [{ name: 'ui', version: '1.0.0', peerDependencies: { react: '^18' } }, ...react],
                { ui: '*', react: '^19' }
            );
            dependencies = graph.packages.get('ui@1.0.0')?.dependencies;
        });

        assert.deepEqual(dependencies, { react: 'react@19.0.0' });
        assert.match(warnings, /ui@1\.0\.0 wants peer react@\^18 but found 19\.0\.0/);
    });
});

test('one version is shared when it satisfies every peer range', async () => {
    await withCacheDir(async () => {
        const graph = await resolveWith(
            [
                { name: 'a', version: '1.0.0', peerDependencies: { react: '>=18' } },
                { name: 'b', version: '1.0.0', peerDependencies: { react: '^18' } },
                ...react,
            ],
            { a: '*', b: '*' }
        );

        assert.equal(graph.packages.get('a@1.0.0')?.dependencies['react'], 'react@18.0.0');
        assert.equal(graph.packages.get('b@1.0.0')?.dependencies['react'], 'react@18.0.0');
    });
});

test('conflicting peer ranges warn', async () => {
    await withCacheDir(async () => {
        const warnings = await captureWarnings(async () => {
            await resolveWith(
                [
                    { name: 'a', version: '1.0.0', peerDependencies: { react: '^19' } },
                    { name: 'b', version: '1.0.0', peerDependencies: { react: '^18' } },
                    ...react,
                ],
                { a: '*', b: '*' }
            );
        });

        assert.match(warnings, /Conflicting peer ranges for react/);
    });
});
