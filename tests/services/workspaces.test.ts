import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { loadProject, workspaceLinks } from '../../src/project.js';
import { syncProject } from '../../src/services/sync.js';
import { buildLockfile, readLockfile } from '../../src/lockfile.js';
import { storedPackage, withCacheDir, withTempProject, writeJson } from '../helpers.js';

const setup = async (root: string, range = 'workspace:*'): Promise<void> => {
    await writeJson(path.join(root, 'package.json'), {
        name: 'mono',
        workspaces: ['packages/*', '!packages/ignored'],
    });
    await writeJson(path.join(root, 'packages/app/package.json'), {
        name: 'app',
        version: '1.0.0',
        dependencies: { lib: range, dep: '^1.0.0' },
    });
    await writeJson(path.join(root, 'packages/lib/package.json'), {
        name: 'lib',
        version: '1.2.0',
        bin: './cli.js',
    });
    await fs.promises.writeFile(path.join(root, 'packages/lib/cli.js'), '#!/usr/bin/env node\n');
    await writeJson(path.join(root, 'packages/ignored/package.json'), { name: 'ignored' });
};

test('loadProject finds the root from a member and skips excluded folders', async () => {
    await withTempProject(async (dir) => {
        const root = await fs.promises.realpath(dir);
        await setup(root);

        const project = await loadProject(path.join(root, 'packages/app'));

        assert.equal(project.rootDir, root);
        assert.equal(project.current.path, 'packages/app');
        assert.deepEqual(
            project.importers.map((importer) => importer.path),
            ['.', 'packages/app', 'packages/lib']
        );
        assert.deepEqual(workspaceLinks(project), { 'packages/app': { lib: 'packages/lib' } });
    });
});

test('a range the workspace does not satisfy comes from the registry', async () => {
    await withTempProject(async (root) => {
        await setup(root, '^2.0.0');
        assert.deepEqual(workspaceLinks(await loadProject(root)), {});
    });
});

test('syncProject links members and registry packages from one store', async () => {
    await withCacheDir(async () => {
        await withTempProject(async (dir) => {
            const root = await fs.promises.realpath(dir);
            await setup(root);
            const dep = await storedPackage('dep', '1.0.0');
            const specs = {
                'packages/app': {
                    dependencies: { lib: 'workspace:*', dep: '^1.0.0' },
                    devDependencies: {},
                },
                'packages/lib': { dependencies: {}, devDependencies: {} },
            };
            await writeJson(
                path.join(root, 'flux-lock.json'),
                buildLockfile(
                    {
                        roots: {},
                        packages: new Map([[dep.id, dep]]),
                        workspaces: { 'packages/app': { dep: dep.id } },
                        links: { 'packages/app': { lib: 'packages/lib' } },
                    },
                    {},
                    {},
                    specs
                )
            );

            await syncProject(await loadProject(root));

            const modules = path.join(root, 'packages/app/node_modules');
            assert.equal(
                await fs.promises.realpath(path.join(modules, 'lib')),
                path.join(root, 'packages/lib')
            );
            assert.equal(
                await fs.promises.realpath(path.join(modules, 'dep')),
                path.join(root, 'node_modules/.flux/dep@1.0.0/node_modules/dep')
            );
            if (process.platform !== 'win32') {
                assert.ok(fs.existsSync(path.join(modules, '.bin/lib')));
            }

            const lockfile = await readLockfile(root);
            assert.deepEqual(lockfile?.importers['packages/app']?.resolved, { dep: 'dep@1.0.0' });
        });
    });
});
