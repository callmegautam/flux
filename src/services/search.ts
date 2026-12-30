import axios from 'axios';
import { config } from '../config.js';
import { FluxError, getErrorMessage } from '../utils/errors.js';
import logger from '../utils/logger.js';

export interface SearchResult {
    name: string;
    version: string;
    description: string;
    date: string;
}

interface SearchResponse {
    objects: Array<{ package: SearchResult }>;
}

export type SearchFetcher = (url: string) => Promise<SearchResponse>;

const fetchSearch: SearchFetcher = async (url) => (await axios.get<SearchResponse>(url)).data;

export const searchRegistry = async (
    query: string,
    limit: number,
    fetcher: SearchFetcher = fetchSearch
): Promise<SearchResult[]> => {
    const url = `${config.registry}-/v1/search?text=${encodeURIComponent(query)}&size=${limit}`;

    let response: SearchResponse;
    try {
        response = await fetcher(url);
    } catch (error) {
        throw new FluxError(`Search failed: ${getErrorMessage(error)}`, 'FLUX_REGISTRY_ERROR');
    }

    return response.objects.map(({ package: found }) => ({
        name: found.name,
        version: found.version,
        description: (found.description ?? '').replace(/\s+/g, ' ').trim(),
        date: found.date.slice(0, 'YYYY-MM-DD'.length),
    }));
};

export const search = async (
    query: string,
    options: { limit: number; isJson?: boolean }
): Promise<void> => {
    try {
        const results = await searchRegistry(query, options.limit);

        if (options.isJson) {
            console.log(JSON.stringify(results, null, 2));
            return;
        }
        if (results.length === 0) {
            logger.info(`No packages found for '${query}'.`);
            return;
        }
        for (const { name, version, description, date } of results) {
            console.log(`${name}@${version}  (${date})`);
            if (description) console.log(`  ${description}`);
        }
    } catch (error) {
        logger.error(getErrorMessage(error));
        process.exit(1);
    }
};
