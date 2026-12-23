// Popularity indexes: works whose bookmarks are counted ahead of time, so our popularity sort can show them
// right away.  This stores them, and runs PopularityIndexer in the background to create and update them.
//
// Only one index is created at a time, by one tab.  Other tabs wait for a lock, so if that tab is closed,
// another one continues.  The state of each index is only in storage, so any tab can start and stop them.
import KeyStorage from '/vview/misc/key-storage.js';
import RequestCache from '/vview/misc/request-cache.js';
import PopularityIndexer, {
    popularityIndexerDefaults, getIndexTiers, createIndexProgress, createUpdateProgress,
} from '/vview/misc/popularity-indexer.js';
import { createIndexedWork, isUpdateDue, matchIndex } from '/vview/misc/popularity-index.js';
import { getSearchRequest, getSearchResults } from '/vview/sites/pixiv/search-request.js';
import { getTierSearch } from '/vview/sites/pixiv/data-sources/popularity-sort.js';
import { getBookmarkCounts } from '/vview/sites/pixiv/data-sources/popularity-pages.js';
import { backgroundSleep } from '/vview/misc/background-sleep.js';
import { helpers } from '/vview/misc/helpers.js';

// All of an index's works are loaded when it's used, so don't let them get too big.
export const maxIndexedWorks = 100000;

// If an index was updated this recently, don't look for anything newer.
const recentTime = 60*60*1000;

// How often to look for indexes that should be updated automatically.
const autoUpdateCheckInterval = 60*60*1000;

// If something fails, try again after these delays before giving up.
const retryDelays = [30*1000, 2*60*1000, 10*60*1000];

// The approximate size of a bookmark count request and a search page, to estimate how much we'll download.
const countRequestSize = 7500, searchPageSize = 20000;

const worksStoragePrefix = "ppixiv-popularity-index-";

// Return a search URL for an index's works.
export function getIndexSearchUrl({ tags, start, end })
{
    let url = new URL("/search?s_mode=tag&type=artwork", ppixiv.plocation);
    if(tags)
        url.searchParams.set("q", tags);
    if(start)
        url.searchParams.set("scd", start);
    if(end)
        url.searchParams.set("ecd", end);
    return url;
}

export default class PopularityIndexes
{
    constructor()
    {
        // Each index is stored as id -> index and id/progress -> progress.  Only the tab that's creating
        // the index changes its progress, so these are separate.
        this._storage = new KeyStorage("ppixiv-popularity-indexes");

        // The index we're creating, as { id, abort, indexer, works }, or null if we aren't.
        this._running = null;

        // True if we're creating indexes, or waiting for another tab that is.
        this._active = false;

        // Search pages that were loaded for an estimate.
        this._searchCache = new RequestCache({ isValid: (result) => !result.error });

        // This is sent when an index is added, removed, started or stopped.
        this._channel = new BroadcastChannel("ppixiv:popularity-indexes-changed");
        this._channel.addEventListener("message", () => this._indexesChanged());
    }

    // Continue creating indexes that weren't finished, and update ones that are updated automatically.
    async start()
    {
        realSetInterval(() => this._startAutoUpdates(), autoUpdateCheckInterval);
        await this._startAutoUpdates();
        await this._indexesChanged();
    }

    async _startAutoUpdates()
    {
        try {
            for(let { index, progress } of await this.getAll())
            {
                if(!isUpdateDue(index, progress))
                    continue;

                console.log("Updating popularity index:", index.tags || "any tag");
                await this._changeIndex(index.id, { autoUpdateStartedAt: Date.now() });
                await this.update(index.id);
            }
        } catch(e) {
            console.error("Couldn't check for popularity index updates:", e);
        }
    }

    // Return all indexes, oldest first: [{ index, progress, status, active }].  active is true for the index
    // that's being worked on, and false if it's waiting for others.  status is only set if this tab is
    // creating the index.  See PopularityIndexer.getStatus.  status.waiting is true if a popularity sort that
    // the user is looking at is going first.
    async getAll()
    {
        let entries = await this._storage.getAll();
        let indexes = [];
        for(let [key, index] of entries)
        {
            if(key.includes("/"))
                continue;

            let progress = entries.get(`${key}/progress`) ?? createIndexProgress(index);
            let status = this._running?.id == key? this._running.indexer?.getStatus():null;
            if(status != null)
                status.waiting = getBookmarkCounts().busy;
            indexes.push({ index, progress, status: status ?? null, active: false });
        }

        // If another tab is working on one, it's the one that was saved last.
        let running = indexes.filter(({ index }) => index.state == "running");
        running.sort((lhs, rhs) => (rhs.progress.savedAt ?? 0) - (lhs.progress.savedAt ?? 0));
        let active = running.find(({ index }) => index.id == this._running?.id) ?? running[0];
        if(active != null)
            active.active = true;

        return indexes.sort((lhs, rhs) => lhs.index.createdAt - rhs.index.createdAt);
    }

    // Find out how big an index would be.  Returns { works, totals, seconds, bytes }.  totals is for add().
    async estimate(index, { signal })
    {
        let totals = new Map();
        let tiers = getIndexTiers(index);
        let queue = [...tiers];
        let runWorker = async() =>
        {
            while(queue.length > 0)
            {
                let tier = queue.shift();
                let { total } = await this._fetchPage(index, { tier, page: 1, start: index.start, end: index.end, signal });
                totals.set(tier, total);
            }
        };
        await Promise.all([runWorker(), runWorker(), runWorker()]);

        let { timePerWork, pageInterval, worksPerPage } = popularityIndexerDefaults;
        let works = [...totals.values()].reduce((total, value) => total + value, 0);
        let pages = works / worksPerPage + tiers.length;
        return {
            works, totals,
            seconds: (works*timePerWork + pages*pageInterval) / 1000,
            bytes: works*countRequestSize + pages*searchPageSize,
        };
    }

    // Add an index, and start creating it.  totals is from estimate().
    async add({ tags, start, end, minBookmarks, everyWork }, { totals })
    {
        let id = `${Date.now()}-${Math.floor(Math.random()*1000000)}`;
        let index = {
            id, tags, start, end, minBookmarks, everyWork,
            state: "running", error: null, createdAt: Date.now(), autoUpdate: null, autoUpdateStartedAt: null,
        };
        await this._storage.multiSet({
            [id]: index,
            [`${id}/progress`]: createIndexProgress(index, { totals }),
        });

        // Ask the browser not to delete this if it runs out of space.  It's fine if it says no.
        navigator.storage?.persist?.().catch(() => { });
        this._notifyChanged();
        return id;
    }

    // Set how often to update an index: "daily", "weekly" or null.
    async setAutoUpdate(id, autoUpdate)
    {
        await this._changeIndex(id, { autoUpdate });
        await this._startAutoUpdates();
    }

    async pause(id) { await this._setState(id, "paused"); }
    async resume(id) { await this._setState(id, "running"); }

    // Look for new works in an index that's finished.
    async update(id)
    {
        let progress = await this._storage.get(`${id}/progress`);
        if(progress?.finishedAt != null && !progress.updating)
            await this._storage.set(`${id}/progress`, createUpdateProgress(progress));
        await this._setState(id, "running");
    }

    async remove(id)
    {
        await this._storage.multiDelete([id, `${id}/progress`]);
        this._notifyChanged();
        indexedDB.deleteDatabase(worksStoragePrefix + id);
    }

    // Return all indexes and their works, for backups.
    async export()
    {
        let indexes = [];
        for(let { index, progress } of await this.getAll())
        {
            let works = await this._getWorksStorage(index.id).getAll();
            indexes.push({ index, progress, works: [...works.values()] });
        }
        return indexes;
    }

    // Import indexes from export().  Ones that we already have are only replaced if the imported one is newer.
    // Return how many were imported.
    async import(indexes)
    {
        let count = 0;
        for(let { index, progress, works } of indexes)
        {
            let { id } = index;
            let existing = (await this.getAll()).find(({ index }) => index.id == id);
            if(existing != null && (existing.index.state == "running" || (existing.progress.savedAt ?? 0) >= (progress.savedAt ?? 0)))
                continue;

            // Add the works first, so we never have an index that says it has works that we don't have.
            let worksStorage = this._getWorksStorage(id);
            const worksAtOnce = 5000;
            for(let start = 0; start < works.length; start += worksAtOnce)
            {
                let worksToAdd = works.slice(start, start + worksAtOnce);
                await worksStorage.multiSet(Object.fromEntries(worksToAdd.map((work) => [work.illustId, work])));
            }

            await this._storage.multiSet({ [id]: index, [`${id}/progress`]: progress });
            ++count;
        }

        if(count > 0)
            this._notifyChanged();
        return count;
    }

    // Change an index's state.  If onlyIfRunning is true, don't replace a change that was made by the user.
    async _setState(id, state, { error=null, onlyIfRunning=false }={})
    {
        let index = await this._storage.get(id);
        if(index == null || (onlyIfRunning && index.state != "running"))
            return;

        await this._changeIndex(id, { state, error });
        this._notifyChanged();
    }

    async _changeIndex(id, changes)
    {
        let index = await this._storage.get(id);
        if(index != null)
            await this._storage.set(id, { ...index, ...changes });
    }

    // Tell this tab and other tabs that something changed.
    _notifyChanged()
    {
        this._channel.postMessage(null);
        this._indexesChanged();
    }

    async _indexesChanged()
    {
        let indexes = await this.getAll();
        let isRunning = (id) => indexes.some(({ index }) => index.id == id && index.state == "running");

        // Stop if the user paused or removed what we're working on.
        if(this._running != null && !isRunning(this._running.id))
            this._running.abort.abort();

        if(this._active || !indexes.some(({ index }) => index.state == "running"))
            return;

        this._active = true;
        try {
            await this._runWithLock(() => this._runIndexes());
        } catch(e) {
            // Don't check again below, so we don't keep trying if storage isn't working.
            console.error("Couldn't create popularity indexes:", e);
            return;
        } finally {
            this._active = false;
        }

        // Check for anything that was started after we stopped looking.
        indexes = await this.getAll();
        if(indexes.some(({ index }) => index.state == "running"))
            this._indexesChanged();
    }

    async _runWithLock(func)
    {
        if(navigator.locks == null)
            return await func();
        return await navigator.locks.request("ppixiv-popularity-indexes", func);
    }

    // Create or update all indexes that should be running.
    async _runIndexes()
    {
        await this._deleteUnusedStorage();

        while(true)
        {
            let next = (await this.getAll()).find(({ index }) => index.state == "running");
            if(next == null)
                return;

            await this._runIndex(next);
        }
    }

    // Delete the works of indexes that were removed.  This is only needed if an index was removed while another
    // tab was still saving it.
    async _deleteUnusedStorage()
    {
        let names = (await indexedDB.databases?.() ?? []).map(({ name }) => name);
        let ids = new Set((await this.getAll()).map(({ index }) => index.id));
        for(let name of names)
        {
            if(name.startsWith(worksStoragePrefix) && !ids.has(name.slice(worksStoragePrefix.length)))
                indexedDB.deleteDatabase(name);
        }
    }

    async _runIndex({ index, progress })
    {
        let { id } = index;
        let abort = new AbortController();
        let { signal } = abort;
        let running = this._running = { id, abort, indexer: null, works: null };
        try {
            let worksStorage = this._getWorksStorage(id);
            let saveProgress = () => this._storage.set(`${id}/progress`, { ...progress, savedAt: Date.now() });
            running.works = await worksStorage.getAll();
            signal.throwIfAborted();
            await saveProgress();

            let bookmarkCounts = getBookmarkCounts();
            running.indexer = new PopularityIndexer({
                index, progress,
                works: running.works,
                fetchPage: (args) => this._fetchPage(index, args),
                getCounts: (works, options) => bookmarkCounts.getMany(works, { ...options, background: true }),
                getViewCount: (illustId) => bookmarkCounts.getViewCount(illustId),
                getFetchedAt: (illustId) => bookmarkCounts.getFetchedAt(illustId),
                getCountsPausedUntil: () => bookmarkCounts.pausedUntil,
                sleep: backgroundSleep,
                waitForTurn: async({ signal }) => {
                    while(bookmarkCounts.busy)
                        await backgroundSleep(1000, { signal });
                },
                save: async({ works }) => {
                    // If this was removed while we were working on it, don't create it again.
                    signal.throwIfAborted();
                    await worksStorage.multiSet(Object.fromEntries(works.map((work) => [work.illustId, work])));
                    await saveProgress();
                },
            });

            await this._runIndexer(running.indexer, { progress, signal });
            await this._setState(id, "finished", { onlyIfRunning: true });
        } catch(e) {
            // If we were stopped, the state was already changed.
            if(signal.aborted)
                return;

            console.error("Couldn't create popularity index:", e);
            await this._setState(id, "paused", { error: e?.message ?? String(e), onlyIfRunning: true });
        } finally {
            this._running = null;
        }
    }

    // Run an indexer.  This can take hours, so keep trying if something fails, in case the connection was lost
    // for a while.
    async _runIndexer(indexer, { progress, signal })
    {
        let retries = 0;
        while(true)
        {
            let getPosition = () => JSON.stringify([progress.position, progress.sources]);
            let startPosition = getPosition();
            try {
                await indexer.run({ signal });
                return;
            } catch(e) {
                signal.throwIfAborted();

                // Start over if we got anywhere since the last time.
                if(getPosition() != startPosition)
                    retries = 0;
                if(retries >= retryDelays.length)
                    throw e;

                console.log("Popularity index stopped, trying again soon:", e);
                await backgroundSleep(retryDelays[retries++], { signal });
            }
        }
    }

    _getWorksStorage(id)
    {
        return new KeyStorage(worksStoragePrefix + id);
    }

    // Load a search page for PopularityIndexer.
    async _fetchPage({ tags }, { tier, page, start, end, signal, retry=false })
    {
        let search = tier == null? tags:getTierSearch(tags, tier);
        let { url, args } = getSearchRequest(getIndexSearchUrl({ tags, start, end }), {
            tags: search, page,
            apiArgs: { q: search, order: "date_d" },
        });

        let { response } = await this._searchCache.get(JSON.stringify([url, args]), ({ signal }) => {
            return helpers.pixivRequest.get(url, args, { signal });
        }, { signal, reload: retry });
        signal?.throwIfAborted();
        if(response.error)
            throw new Error(`Search failed: ${response.message}`);

        let { data, lastPage, total } = getSearchResults(response);
        return {
            works: data.filter(({ isAdContainer }) => !isAdContainer).map((illust) => createIndexedWork(illust, { tier })),
            lastPage, total,
        };
    }

    // Find works for a popularity sort: { works, sources }.  See PopularitySort's getKnownWorks.
    async getWorksForSearch({ tags, params })
    {
        let worksById = new Map(), sources = new Map();
        for(let { index, progress } of await this.getAll())
        {
            let match = matchIndex(index, { tags, params });
            if(match == null || progress.workCount == 0)
                continue;

            // This is a cache, so just ignore it if it can't be loaded.
            let works = [];
            try {
                works = this._running?.id == index.id && this._running.works != null?
                    this._running.works:await this._getWorksStorage(index.id).getAll();
            } catch(e) {
                console.error("Couldn't load a popularity index:", e);
                continue;
            }

            for(let work of works.values())
            {
                // Works can be in more than one index.  Use the newest count.
                if(match.matches(work) && !(worksById.get(work.illustId)?.fetchedAt >= work.fetchedAt))
                    worksById.set(work.illustId, work);
            }

            if(!match.complete)
                continue;

            for(let { tier, checkedAt } of progress.sources)
            {
                if(checkedAt == null)
                    continue;

                let knownUntil = checkedAt - popularityIndexerDefaults.updateOverlap;
                if(!(sources.get(tier)?.knownUntil >= knownUntil))
                    sources.set(tier, { knownUntil, skip: Date.now() - checkedAt < recentTime });
            }
        }

        return { works: [...worksById.values()], sources };
    }
}
