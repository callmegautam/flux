import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { config } from '../config.js';
import { packagePath } from '../store/packages.js';
import { pathExists } from '../store/atomic.js';
import { builtMarkerPath, linkBin, virtualNodeModules, virtualPackageDir } from '../store/linker.js';
import { FluxError } from '../utils/errors.js';
import logger from '../utils/logger.js';
import { VERSION } from '../version.js';
import type { ResolutionGraph, ResolvedPackage } from '../resolver/resolve.js';
import type { PackageJson } from '../types/package-json.js';

const DEPENDENCY_EVENTS = ['preinstall', 'install', 'postinstall'] as const;

export interface PackageBuild {
    manifest: PackageJson;
    scripts: Array<[string, string]>;
}

export interface BuildPlan {
    builds: Map<string, PackageBuild>;
    skipped: string[];
}

export const installScripts = async (packageDir: string): Promise<PackageBuild | null> => {
    let manifest: PackageJson;
    try {
        manifest = JSON.parse(
            await fs.promises.readFile(path.join(packageDir, 'package.json'), 'utf8')
        ) as PackageJson;
    } catch {
        return null;
    }

    const declared = { ...manifest.scripts };

    // npm builds native addons implicitly when a package only ships binding.gyp.
    if (
        !declared['install'] &&
        !declared['preinstall'] &&
        (await pathExists(path.join(packageDir, 'binding.gyp')))
    ) {
        declared['install'] = 'node-gyp rebuild';
    }

    const scripts = DEPENDENCY_EVENTS.flatMap((event) => {
        const command = declared[event];
        return command ? [[event, command] as [string, string]] : [];
    });

    return scripts.length > 0 ? { manifest, scripts } : null;
};

export const planBuilds = async (
    graph: ResolutionGraph,
    allowed: ReadonlySet<string>
): Promise<BuildPlan> => {
    const builds = new Map<string, PackageBuild>();
    const skipped = new Set<string>();

    for (const pkg of graph.packages.values()) {
        const build = await installScripts(packagePath(pkg.integrity));
        if (!build) continue;
        if (allowed.has(pkg.name)) builds.set(pkg.id, build);
        else skipped.add(pkg.name);
    }

    return { builds, skipped: [...skipped].sort() };
};

export const dependencyOrder = (graph: ResolutionGraph): ResolvedPackage[] => {
    const visited = new Set<string>();
    const ordered: ResolvedPackage[] = [];

    const visit = (id: string): void => {
        const pkg = graph.packages.get(id);
        if (!pkg || visited.has(id)) return;
        visited.add(id);
        Object.values(pkg.dependencies).sort().forEach(visit);
        ordered.push(pkg);
    };

    [...graph.packages.keys()].sort().forEach(visit);
    return ordered;
};

interface ScriptRun {
    event: string;
    command: string;
    cwd: string;
    rootDir: string;
    manifest: PackageJson;
    binDirs: string[];
    isQuiet: boolean;
}

const runScript = (script: ScriptRun): Promise<void> =>
    new Promise((resolve, reject) => {
        const child = spawn(script.command, {
            shell: true,
            cwd: script.cwd,
            stdio: script.isQuiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
            env: {
                ...process.env,
                PATH: [...script.binDirs, process.env.PATH ?? ''].join(path.delimiter),
                INIT_CWD: script.rootDir,
                npm_lifecycle_event: script.event,
                npm_lifecycle_script: script.command,
                npm_package_name: script.manifest.name ?? '',
                npm_package_version: script.manifest.version ?? '',
                npm_package_json: path.join(script.cwd, 'package.json'),
                npm_config_registry: config.registry,
                npm_config_user_agent: `flux/${VERSION} node/${process.version} ${process.platform} ${process.arch}`,
            },
        });

        const output: Buffer[] = [];
        child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
        child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));

        const fail = (reason: string): void => {
            const name = script.manifest.name ?? path.basename(script.cwd);
            const log = Buffer.concat(output).toString().trim();
            reject(
                new FluxError(
                    `The ${script.event} script of ${name} failed (${reason}).${log ? `\n${log}` : ''}`,
                    'FLUX_SCRIPT_ERROR'
                )
            );
        };

        child.on('error', (error) => fail(error.message));
        child.on('close', (code, signal) => {
            if (code === 0) resolve();
            else fail(signal ?? `exit code ${code}`);
        });
    });

export const runBuilds = async (
    rootDir: string,
    graph: ResolutionGraph,
    plan: BuildPlan
): Promise<void> => {
    const nodeModules = path.join(rootDir, 'node_modules');

    for (const pkg of dependencyOrder(graph)) {
        const build = plan.builds.get(pkg.id);
        const marker = builtMarkerPath(nodeModules, pkg);
        if (!build || (await pathExists(marker))) continue;

        const ownNodeModules = virtualNodeModules(nodeModules, pkg);
        for (const depId of Object.values(pkg.dependencies)) {
            const dep = graph.packages.get(depId);
            if (dep) await linkBin(ownNodeModules, dep, virtualPackageDir(nodeModules, dep));
        }

        logger.info(`Running install scripts for ${pkg.id}...`);
        for (const [event, command] of build.scripts) {
            await runScript({
                event,
                command,
                cwd: virtualPackageDir(nodeModules, pkg),
                rootDir,
                manifest: build.manifest,
                binDirs: [path.join(ownNodeModules, '.bin'), path.join(nodeModules, '.bin')],
                isQuiet: true,
            });
        }
        await fs.promises.writeFile(marker, '');
    }
};

export const runProjectScripts = async (
    rootDir: string,
    dir: string,
    manifest: PackageJson,
    events: readonly string[]
): Promise<void> => {
    for (const event of events) {
        const command = manifest.scripts?.[event];
        if (!command) continue;

        logger.info(`Running ${event} script...`);
        await runScript({
            event,
            command,
            cwd: dir,
            rootDir,
            manifest,
            binDirs: [...new Set([dir, rootDir])].map((base) =>
                path.join(base, 'node_modules', '.bin')
            ),
            isQuiet: false,
        });
    }
};
