import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { pruneStore } from '../../src/store/prune.js';
import { linkGraph } from '../../src/store/linker.js';
import { hasPackage, markCopied } from '../../src/store/packages.js';
import { storedPackage, withCacheDir, withTempProject } from '../helpers.js';

test('prune removes only packages no project links to', async () => {
    await withCacheDir(async () => {
        await withTempProject(async (project) => {
            const used = await storedPackage('used', '1.0.0');
            const unused = await storedPackage('unused', '1.0.0');
            const copied = await storedPackage('copied', '1.0.0');
            await markCopied(copied.integrity);
            await linkGraph(project, {
                roots: { used: used.id },
                packages: new Map([[used.id, used]]),
            });

            const preview = await pruneStore({ isDryRun: true });
            assert.deepEqual(preview.packages, ['unused@1.0.0']);
            assert.ok(await hasPackage(unused.integrity));

            const report = await pruneStore();
            assert.deepEqual(report.packages, ['unused@1.0.0']);
            assert.equal(report.keptCopies, 1);
            assert.equal(await hasPackage(unused.integrity), false);
            assert.ok(await hasPackage(used.integrity));
            assert.ok(await hasPackage(copied.integrity));
            assert.ok(fs.existsSync(path.join(project, 'node_modules/used/package.json')));
        });
    });
});

test('prune leaves staging folders of a running install alone', async () => {
    await withCacheDir(async (cache) => {
        const staged = path.join(cache, 'packages/staging.1-ab.tmp/lib/deep');
        await fs.promises.mkdir(staged, { recursive: true });

        assert.deepEqual((await pruneStore()).packages, []);
        assert.ok(fs.existsSync(staged));
    });
});

test('a package dropped from a project becomes prunable', async () => {
    await withCacheDir(async () => {
        await withTempProject(async (project) => {
            const old = await storedPackage('old', '1.0.0');
            await linkGraph(project, { roots: { old: old.id }, packages: new Map([[old.id, old]]) });
            await linkGraph(project, { roots: {}, packages: new Map() });

            assert.deepEqual((await pruneStore()).packages, ['old@1.0.0']);
        });
    });
});
