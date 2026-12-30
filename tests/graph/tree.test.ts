import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTree, findPaths, renderTree } from '../../src/graph/tree.js';
import type { Lockfile } from '../../src/lockfile.js';

const entry = (dependencies?: Record<string, string>) => ({
    resolution: { tarball: '', integrity: '' },
    dependencies,
});

const lockfile: Lockfile = {
    lockfileVersion: 1,
    importers: { '.': { dependencies: { a: '*', b: '*' }, devDependencies: {} } },
    roots: { a: 'a@1.0.0', b: 'b@1.0.0' },
    packages: {
        'a@1.0.0': entry({ shared: 'shared@1.0.0' }),
        'b@1.0.0': entry({ shared: 'shared@1.0.0' }),
        'shared@1.0.0': entry({ leaf: 'leaf@1.0.0' }),
        'leaf@1.0.0': entry({ a: 'a@1.0.0' }),
    },
};

test('the tree prints each subtree once and survives cycles', () => {
    const [root] = buildTree(lockfile);

    assert.deepEqual(renderTree(root?.dependencies ?? []), [
        '├── a@1.0.0',
        '│   └── shared@1.0.0',
        '│       └── leaf@1.0.0',
        '│           └── a@1.0.0 (deduped)',
        '└── b@1.0.0',
        '    └── shared@1.0.0 (deduped)',
    ]);
});

test('depth 0 keeps direct dependencies only', () => {
    const [root] = buildTree(lockfile, 0);
    assert.deepEqual(renderTree(root?.dependencies ?? []), ['├── a@1.0.0', '└── b@1.0.0']);
});

test('findPaths returns every route from the root', () => {
    assert.deepEqual(
        findPaths(lockfile, 'shared').map((found) => found.chain),
        [
            ['a@1.0.0', 'shared@1.0.0'],
            ['b@1.0.0', 'shared@1.0.0'],
        ]
    );
    assert.deepEqual(findPaths(lockfile, 'absent'), []);
});
