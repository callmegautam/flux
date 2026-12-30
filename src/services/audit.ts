import axios from 'axios';
import { config } from '../config.js';
import { findPaths, importerRoots, splitId } from '../graph/tree.js';
import type { Lockfile } from '../lockfile.js';
import { FluxError, getErrorMessage } from '../utils/errors.js';
import logger from '../utils/logger.js';
import { readProjectLockfile } from './read-project-lockfile.js';

export const SEVERITIES = ['low', 'moderate', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

const EXIT_VULNERABLE = 1;
const EXIT_FAILED = 2;

interface Advisory {
    title: string;
    url: string;
    severity: string;
    vulnerable_versions: string;
}

export interface Finding {
    name: string;
    severity: string;
    range: string;
    title: string;
    url: string;
    path: string;
}

export type AdvisoryFetcher = (
    body: Record<string, string[]>
) => Promise<Record<string, Advisory[]>>;

// Always npm: the Flux registry has no advisory database.
const fetchAdvisories: AdvisoryFetcher = async (body) =>
    (
        await axios.post<Record<string, Advisory[]>>(
            `${config.registry}-/npm/v1/security/advisories/bulk`,
            body
        )
    ).data;

export const productionIds = (lockfile: Lockfile): Set<string> => {
    const reached = new Set<string>(
        Object.entries(lockfile.importers).flatMap(([at, importer]) =>
            Object.keys(importer.dependencies).flatMap(
                (name) => importerRoots(lockfile, at)[name] ?? []
            )
        )
    );
    for (const id of reached) {
        Object.values(lockfile.packages[id]?.dependencies ?? {}).forEach((dep) => reached.add(dep));
    }
    return reached;
};

const severityRank = (severity: string): number => SEVERITIES.indexOf(severity as Severity);

export const auditLockfile = async (
    lockfile: Lockfile,
    options: { isProduction?: boolean; fetcher?: AdvisoryFetcher } = {}
): Promise<Finding[]> => {
    const ids = options.isProduction
        ? [...productionIds(lockfile)]
        : Object.keys(lockfile.packages);
    const versions: Record<string, string[]> = {};

    for (const id of ids.sort()) {
        const { name, version } = splitId(id);
        (versions[name] ??= []).push(version);
    }
    if (ids.length === 0) return [];

    let advisories: Record<string, Advisory[]>;
    try {
        advisories = await (options.fetcher ?? fetchAdvisories)(versions);
    } catch (error) {
        throw new FluxError(`Audit request failed: ${getErrorMessage(error)}`, 'FLUX_AUDIT_ERROR');
    }

    return Object.entries(advisories)
        .flatMap(([name, list]) => {
            const [shortest] = findPaths(lockfile, name).sort(
                (a, b) => a.chain.length - b.chain.length
            );
            return list.map((advisory) => ({
                name,
                severity: advisory.severity,
                range: advisory.vulnerable_versions,
                title: advisory.title,
                url: advisory.url,
                path: shortest?.chain.join(' > ') ?? name,
            }));
        })
        .sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || a.name.localeCompare(b.name));
};

export const meetsLevel = (findings: Finding[], level: Severity): boolean =>
    findings.some((finding) => severityRank(finding.severity) >= severityRank(level));

export const audit = async (options: {
    level: Severity;
    isProduction?: boolean;
    isJson?: boolean;
}): Promise<void> => {
    try {
        const { lockfile } = await readProjectLockfile();
        const findings = await auditLockfile(lockfile, { isProduction: options.isProduction });

        if (options.isJson) {
            console.log(JSON.stringify(findings, null, 2));
        } else if (findings.length === 0) {
            logger.success('No known vulnerabilities found.');
        } else {
            for (const finding of findings) {
                console.log(`\n[${finding.severity}] ${finding.name} ${finding.range}`);
                console.log(`  ${finding.title}`);
                console.log(`  ${finding.url}`);
                console.log(`  via ${finding.path}`);
            }
            logger.warning(`${findings.length} advisories found.`);
        }

        if (meetsLevel(findings, options.level)) process.exitCode = EXIT_VULNERABLE;
    } catch (error) {
        logger.error(getErrorMessage(error));
        process.exit(EXIT_FAILED);
    }
};
