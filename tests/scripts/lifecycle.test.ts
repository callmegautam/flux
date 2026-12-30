import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { planBuilds, runBuilds } from '../../src/scripts/lifecycle.js';
import { linkGraph, virtualPackageDir } from '../../src/store/linker.js';
import { packagePath } from '../../src/store/packages.js';
import { syncProject } from '../../src/services/sync.js';
import { loadProject } from '../../src/project.js';
import { buildLockfile } from '../../src/lockfile.js';
import { storedPackage, withCacheDir, withTempProject, writeJson } from '../helpers.js';
import type { ResolutionGraph, ResolvedPackage } from '../../src/resolver/resolve.js';

const append = (file: string, text: string): string =>
    `node -e "require('fs').appendFileSync('${file}', '${text}')"`;

const graphOf = (packages: ResolvedPackage[]): ResolutionGraph => ({
    roots: Object.fromEntries(packages.map((pkg) => [pkg.name, pkg.id])),
    packages: new Map(packages.map((pkg) => [pkg.id, pkg])),
});

const install = async (project: string, graph: ResolutionGraph, allowed: string[]) => {
    const plan = await planBuilds(graph, new Set(allowed));
    await linkGraph(project, graph, {
        copy: new Set(plan.builds.keys()),
        beforeBins: () => runBuilds(project, graph, plan),
    });
    return plan;
};

test('only allowed packages run, in dependency order, without touching the store', async () => {
    await withCacheDir(async () => {
        await withTempProject(async (project) => {
            const log = path.join(project, 'order.log').split(path.sep).join('/');
            const child = await storedPackage('child', '1.0.0', {
                scripts: { postinstall: append(log, 'child ') },
                files: { 'index.js': 'original' },
            });
            const parent = await storedPackage('a-parent', '1.0.0', {
                dependencies: { child: child.id },
                scripts: { install: append(log, 'parent ') },
            });
            const writer = await storedPackage('writer', '1.0.0', {
                scripts: { postinstall: append('index.js', ' patched') },
                files: { 'index.js': 'original' },
            });
            const blocked = await storedPackage('blocked', '1.0.0', {
                scripts: { postinstall: append(log, 'blocked ') },
            });
            const graph = graphOf([parent, child, writer, blocked]);
            const allowed = ['a-parent', 'child', 'writer'];

            const plan = await install(project, graph, allowed);
            await install(project, graph, allowed);

            assert.deepEqual(plan.skipped, ['blocked']);
            assert.equal(await fs.promises.readFile(log, 'utf8'), 'child parent ');

            const built = virtualPackageDir(path.join(project, 'node_modules'), writer);
            assert.equal(
                await fs.promises.readFile(path.join(built, 'index.js'), 'utf8'),
                'original patched'
            );
            assert.equal(
                await fs.promises.readFile(
                    path.join(packagePath(writer.integrity), 'index.js'),
                    'utf8'
                ),
                'original'
            );
        });
    });
});

test('a failing script reports the package and its output, then runs again', async () => {
    await withCacheDir(async () => {
        await withTempProject(async (project) => {
            const broken = await storedPackage('broken', '1.0.0', {
                scripts: { postinstall: 'node -e "console.log(\'boom\'); process.exit(3)"' },
            });

            for (let attempt = 0; attempt < 2; attempt++) {
                await assert.rejects(
                    install(project, graphOf([broken]), ['broken']),
                    /postinstall script of broken failed \(exit code 3\)[\s\S]*boom/
                );
            }
        });
    });
});

test('ignoreScripts skips dependency and project scripts', async () => {
    await withCacheDir(async () => {
        await withTempProject(async (project) => {
            const log = path.join(project, 'ran.log').split(path.sep).join('/');
            const pkg = await storedPackage('native', '1.0.0', {
                scripts: { postinstall: append(log, 'dependency ') },
            });
            await writeJson(path.join(project, 'package.json'), {
                dependencies: { native: '^1.0.0' },
                flux: { onlyBuiltDependencies: ['native'] },
                scripts: { postinstall: append(log, 'root ') },
            });
            await writeJson(
                path.join(project, 'flux-lock.json'),
                buildLockfile(graphOf([pkg]), { native: '^1.0.0' }, {})
            );

            const loaded = await loadProject(project);
            await syncProject(loaded, { ignoreScripts: true, runsProjectScripts: true });
            assert.equal(fs.existsSync(log), false);

            await syncProject(loaded, { runsProjectScripts: true });
            assert.equal(await fs.promises.readFile(log, 'utf8'), 'dependency root ');
        });
    });
});
