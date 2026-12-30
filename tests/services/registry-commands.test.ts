import test from 'node:test';
import assert from 'node:assert/strict';
import { auditLockfile, meetsLevel } from '../../src/services/audit.js';
import { searchRegistry } from '../../src/services/search.js';
import type { Lockfile } from '../../src/lockfile.js';

const entry = (dependencies?: Record<string, string>) => ({
    resolution: { tarball: '', integrity: '' },
    dependencies,
});

const lockfile: Lockfile = {
    lockfileVersion: 1,
    importers: {
        '.': { dependencies: { app: '*' }, devDependencies: { tool: '*' } },
    },
    roots: { app: 'app@1.0.0', tool: 'tool@1.0.0' },
    packages: {
        'app@1.0.0': entry({ bad: 'bad@1.0.0' }),
        'bad@1.0.0': entry(),
        'tool@1.0.0': entry(),
    },
};

test('audit sends exact versions and reports the path', async () => {
    let sent: Record<string, string[]> = {};
    const findings = await auditLockfile(lockfile, {
        fetcher: async (body) => {
            sent = body;
            return {
                bad: [
                    {
                        title: 'Broken',
                        url: 'https://example.test/1',
                        severity: 'high',
                        vulnerable_versions: '<2',
                    },
                ],
            };
        },
    });

    assert.deepEqual(sent, { app: ['1.0.0'], bad: ['1.0.0'], tool: ['1.0.0'] });
    assert.equal(findings[0]?.path, 'app@1.0.0 > bad@1.0.0');
    assert.ok(meetsLevel(findings, 'high'));
    assert.ok(!meetsLevel(findings, 'critical'));
});

test('audit --prod leaves devDependencies out', async () => {
    let sent: Record<string, string[]> = {};
    await auditLockfile(lockfile, {
        isProduction: true,
        fetcher: async (body) => {
            sent = body;
            return {};
        },
    });

    assert.deepEqual(Object.keys(sent).sort(), ['app', 'bad']);
});

test('search trims descriptions and dates', async () => {
    const results = await searchRegistry('left pad', 2, async (url) => {
        assert.match(url, /-\/v1\/search\?text=left%20pad&size=2$/);
        return {
            objects: [
                {
                    package: {
                        name: 'left-pad',
                        version: '1.3.0',
                        description: 'Pads\n  left',
                        date: '2018-04-09T00:00:00.000Z',
                    },
                },
            ],
        };
    });

    assert.deepEqual(results, [
        { name: 'left-pad', version: '1.3.0', description: 'Pads left', date: '2018-04-09' },
    ]);
});

test('search reports a network failure', async () => {
    await assert.rejects(
        searchRegistry('x', 1, async () => {
            throw new Error('offline');
        }),
        /Search failed: offline/
    );
});
