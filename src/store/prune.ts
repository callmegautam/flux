import fs from 'fs';
import path from 'path';
import { config } from '../config.js';
import { metadataRoot, packageRoot, tarballRoot } from './paths.js';
import { pathExists, tempPathFor } from './atomic.js';
import { copiedMarkerPath } from './packages.js';

export interface PruneReport {
    packages: string[];
    keptCopies: number;
    metadata: number;
    freedBytes: number;
}

interface Usage {
    bytes: number;
    isLinked: boolean;
}

const subdirectories = async (dir: string): Promise<string[]> => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
};

const storeEntries = async (): Promise<string[]> => {
    let level = [packageRoot()];
    // packages/<algorithm>/<first byte>/<rest of digest>
    for (let depth = 0; depth < 3; depth++) {
        level = (await Promise.all(level.map(subdirectories))).flat();
    }
    // Staging folders of running installs are named *.tmp.
    return level.filter((dir) => !path.relative(packageRoot(), dir).includes('.tmp'));
};

const measure = async (dir: string): Promise<Usage> => {
    const usage: Usage = { bytes: 0, isLinked: false };

    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            const nested = await measure(full);
            usage.bytes += nested.bytes;
            usage.isLinked ||= nested.isLinked;
        } else if (entry.isFile()) {
            const stats = await fs.promises.stat(full);
            usage.bytes += stats.size;
            usage.isLinked ||= stats.nlink > 1;
        }
    }

    return usage;
};

// Renaming first means an install never sees a half deleted package.
const removeDirectory = async (dir: string): Promise<void> => {
    const trash = tempPathFor(dir);
    await fs.promises.rename(dir, trash);
    await fs.promises.rm(trash, { recursive: true, force: true });
};

export const pruneStore = async (options: { isDryRun?: boolean } = {}): Promise<PruneReport> => {
    const report: PruneReport = { packages: [], keptCopies: 0, metadata: 0, freedBytes: 0 };

    for (const dir of await storeEntries()) {
        const usage = await measure(dir);
        if (usage.isLinked) continue;
        if (await pathExists(copiedMarkerPath(dir))) {
            report.keptCopies++;
            continue;
        }

        const manifest = await fs.promises
            .readFile(path.join(dir, 'package.json'), 'utf8')
            .then((raw) => JSON.parse(raw) as { name?: string; version?: string })
            .catch(() => ({ name: undefined, version: undefined }));
        report.packages.push(
            manifest.name ? `${manifest.name}@${manifest.version}` : path.relative(packageRoot(), dir)
        );

        const tarball = `${path.join(tarballRoot(), path.relative(packageRoot(), dir))}.tgz`;
        const tarballBytes = await fs.promises.stat(tarball).then(
            (stats) => stats.size,
            () => 0
        );
        report.freedBytes += usage.bytes + tarballBytes;

        if (options.isDryRun) continue;
        await removeDirectory(dir);
        await fs.promises.rm(tarball, { force: true });
    }

    for (const name of await fs.promises.readdir(metadataRoot()).catch(() => [])) {
        const file = path.join(metadataRoot(), name);
        const stats = await fs.promises.stat(file);
        if (Date.now() - stats.mtimeMs < config.metadataTtlMs) continue;

        report.metadata++;
        report.freedBytes += stats.size;
        if (!options.isDryRun) await fs.promises.rm(file, { force: true });
    }

    report.packages.sort();
    return report;
};
