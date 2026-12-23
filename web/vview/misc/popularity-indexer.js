// Find the works in a popularity index and count their bookmarks.  See popularity-index.js.
//
// This uses the same users入り searches as PopularitySort, but loads all of them instead of stopping when the
// user leaves.  Everything is saved after each search page, so it can be stopped at any time and continued
// later, even by another tab.
//
// Once an index is finished, it can be updated.  This only looks for new works, and counts works again if
// their counts are old.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.
import { popularitySortDefaults } from '/vview/sites/pixiv/data-sources/popularity-sort.js';
import { getPixivDay } from '/vview/misc/popularity-index.js';

const dayTime = 24*60*60*1000;

export const popularityIndexerDefaults = Object.freeze({
    tiers: popularitySortDefaults.tiers,

    // The minimum time between search pages.  These are associated with the user's account.
    pageInterval: 1000,

    // The number of works on a search page.
    worksPerPage: 60,

    // users入り tags are usually added a while after a work is posted.  When updating, look this far back
    // before the last time we looked.
    updateOverlap: 14*dayTime,

    // When updating, count works again if their count is older than the work's age multiplied by this, within
    // this range.
    recountAgeFactor: 1/10,
    minRecountTime: dayTime,
    maxRecountTime: 180*dayTime,

    // How long we expect this to take, until we've measured it.
    timePerWork: 200,
});

// Return the users入り tags an index searches for.  This is just null if it looks at every work.
export function getIndexTiers({ everyWork, minBookmarks }, { tiers }=popularityIndexerDefaults)
{
    // Works often have more bookmarks than their tag says, so include tiers a bit below the minimum.  This is
    // the same as PopularitySort.
    return everyWork? [null]:tiers.filter((tier) => tier >= minBookmarks / 2);
}

// Return the progress of an index that hasn't started yet.  This is stored with the index.
//
// totals is an optional Map from tiers to the number of works in each.
export function createIndexProgress(index, { totals=new Map() }={})
{
    return {
        // The searches to load, in order.  checkedAt is when we started the last time we finished it.
        sources: getIndexTiers(index).map((tier) => ({
            tier, total: totals.get(tier) ?? null, seen: 0, finished: false, startedAt: null, checkedAt: null,
        })),

        // Where we are in the first source that isn't finished.  If until is set, only look at works posted
        // on that day and earlier.
        position: { page: 1, until: null },

        // The number of works we've counted.
        workCount: 0,

        // The last time everything was finished, and whether we're updating it since then.
        finishedAt: null,
        updating: false,
    };
}

// Return the progress to update an index that was finished.
export function createUpdateProgress(progress)
{
    return {
        ...progress,
        sources: progress.sources.map((source) => ({ ...source, finished: false, startedAt: null })),
        position: { page: 1, until: null },
        updating: true,
    };
}

export default class PopularityIndexer
{
    constructor({
        index,

        // The index's progress, and its works by illust ID.  These are updated as we go.
        progress,
        works=new Map(),

        // Load a search page: fetchPage({ tier, page, start, end, signal, retry }).  If retry is true, we've
        // already loaded this page and didn't get what we expected.  Returns { works, lastPage, total }, with
        // works in the format in popularity-index.js, newest first.
        fetchPage,

        // The same as PopularitySort.
        getCounts,
        getViewCount=() => null,
        getFetchedAt=() => null,
        getCountsPausedUntil=() => null,

        // Wait until nothing more important is making requests.
        waitForTurn=async({ signal }) => { },

        // Store new and changed works, and the current progress.
        save=async({ works, progress }) => { },

        // This is called when getStatus() changes.
        onStatus=() => { },

        now=() => Date.now(),
        sleep,
        config={},
    })
    {
        this._config = { ...popularityIndexerDefaults, ...config };
        this._index = index;
        this._progress = progress;
        this._works = works;
        this._worksToSave = new Map();
        this._fetchPage = fetchPage;
        this._getCounts = getCounts;
        this._getViewCount = getViewCount;
        this._getFetchedAt = getFetchedAt;
        this._getCountsPausedUntil = getCountsPausedUntil;
        this._waitForTurn = waitForTurn;
        this._save = save;
        this._onStatus = onStatus;
        this._now = now;
        this._sleep = sleep;

        this._lastPageAt = null;
        this._timePerWork = this._config.timePerWork;

        // The number of works that were counted since the last time we saved.
        this._unsavedCount = 0;

        // The works that are being counted again, or null if we aren't doing that yet.
        this._recount = null;

        // If requests are stopped, the time they'll continue.
        this._pausedUntil = null;
    }

    // Return what we're doing: { workCount, seen, total, timeLeft, pausedUntil, recounting }.  total is null if
    // we don't know it, and timeLeft is null if we can't tell.
    getStatus()
    {
        let seen, total;
        if(this._recount != null)
            ({ seen, total } = this._recount);
        else if(!this._progress.updating)
        {
            // Works that have several of the tags are included more than once, so this is a bit too high.
            let { sources } = this._progress;
            seen = sum(sources.map((source) => source.seen)) + this._unsavedCount;
            if(sources.every((source) => source.total != null))
                total = sum(sources.map((source) => source.finished? source.seen:Math.max(source.total, source.seen)));
        }

        return {
            workCount: this._works.size + (this._recount == null? this._unsavedCount:0),
            seen: seen ?? null,
            total: total ?? null,
            timeLeft: total != null && this._pausedUntil == null? Math.max(total - seen, 0) * this._timePerWork:null,
            pausedUntil: this._pausedUntil,
            recounting: this._recount != null,
        };
    }

    // Continue until everything is finished.  If this throws an exception or is aborted, calling it again
    // continues where it stopped.
    async run({ signal=null }={})
    {
        this._unsavedCount = 0;
        this._recount = null;
        signal?.throwIfAborted();

        // If we stopped because we couldn't save, don't continue until we can.
        if(this._worksToSave.size > 0)
            await this._saveProgress([]);

        await this._loadTotals({ signal });

        let { sources } = this._progress;
        let source;
        while((source = sources.find(({ finished }) => !finished)) != null)
            await this._loadNextPage(source, { signal });

        await this._recountWorks({ signal });

        this._recount = null;
        this._progress.updating = false;
        this._progress.finishedAt = this._now();
        await this._saveProgress([]);
    }

    // Find out how many works there are.  This isn't needed for updates, since we won't look at all of them.
    async _loadTotals({ signal })
    {
        if(this._progress.updating)
            return;

        for(let source of this._progress.sources)
        {
            if(source.total != null)
                continue;

            let { total } = await this._loadPage(source, { page: 1, end: this._index.end, signal });
            source.total = total;
            this._onStatus();
        }
    }

    // Load the next search page of a source and count its works, then move past it.
    async _loadNextPage(source, { signal })
    {
        // Works posted after we start are only found by the next update.
        source.startedAt ??= this._now();

        let { page, until } = this._progress.position;
        let end = until ?? this._index.end;
        let startedAt = this._now();
        let result = await this._loadPage(source, { page, end, signal });

        // If this is empty but there should be more pages after it, try again once, in case it was a
        // temporary problem.
        if(result.works.length == 0 && page < result.lastPage)
            result = await this._loadPage(source, { page, end, signal, retry: true });

        // Works can be listed more than once.
        let newWorks = new Map();
        for(let work of result.works)
        {
            if(!this._works.has(work.illustId))
                newWorks.set(work.illustId, work);
        }

        newWorks = [...newWorks.values()];
        await this._countWorks(newWorks, { signal });
        for(let work of newWorks)
            this._works.set(work.illustId, work);
        this._unsavedCount = 0;
        source.seen += result.works.length;

        // Only measure pages where everything had to be counted.  Pages with a few works take longer for each of
        // them, so they don't change this much.
        if(newWorks.length > 0 && newWorks.length == result.works.length)
        {
            let timePerWork = (this._now() - startedAt) / newWorks.length;
            let weight = 0.2 * Math.min(newWorks.length / this._config.worksPerPage, 1);
            this._timePerWork = this._timePerWork*(1-weight) + timePerWork*weight;
        }

        this._moveToNextPage(source, { page, until, result });
        await this._saveProgress(newWorks);
    }

    // Update our position after loading a page.
    _moveToNextPage(source, { page, until, result: { works, lastPage, total } })
    {
        let finish = () =>
        {
            source.finished = true;
            source.checkedAt = source.startedAt;
            this._progress.position = { page: 1, until: null };
        };

        // If we've already looked at everything before this, we're finished.
        let oldestDate = works.at(-1)?.createDate;
        if(source.checkedAt != null && oldestDate != null && Date.parse(oldestDate) < source.checkedAt - this._config.updateOverlap)
        {
            finish();
            return;
        }

        if(page < lastPage)
        {
            this._progress.position = { page: page + 1, until };
            return;
        }

        // Pixiv limits the number of pages.  If there's more after the last one, start again from the date we
        // reached.  This looks at that day again, since we don't know how much of it we've seen.  If we didn't
        // get past a single day, we can't go any further.
        if(total > lastPage * this._config.worksPerPage && oldestDate != null)
        {
            let day = getPixivDay(oldestDate);
            if(day != until)
            {
                this._progress.position = { page: 1, until: day };
                return;
            }
        }

        finish();
    }

    // Count works again if we couldn't get their count, or if it's old.
    async _recountWorks({ signal })
    {
        let works = [...this._works.values()].filter((work) => this._needsRecount(work));

        // Start with the most popular ones, since those are seen first.
        works.sort((lhs, rhs) => (rhs.bookmarkCount ?? Infinity) - (lhs.bookmarkCount ?? Infinity) || 0);

        this._recount = { seen: 0, total: works.length };
        let chunkSize = this._config.worksPerPage;
        for(let start = 0; start < works.length; start += chunkSize)
        {
            await this._waitForTurn({ signal });

            let chunk = works.slice(start, start + chunkSize);
            await this._countWorks(chunk, { signal });
            await this._saveProgress(chunk);
        }
    }

    _needsRecount({ bookmarkCount, createDate, fetchedAt })
    {
        if(bookmarkCount == null)
            return true;

        let { recountAgeFactor, minRecountTime, maxRecountTime } = this._config;
        let age = this._now() - Date.parse(createDate);
        let recountTime = Math.min(Math.max(age * recountAgeFactor || 0, minRecountTime), maxRecountTime);
        return this._now() - fetchedAt > recountTime;
    }

    // Look up counts for works, and store them in the works.  If requests are stopped, wait and continue.
    async _countWorks(works, { signal })
    {
        let addCount = (work, bookmarkCount) =>
        {
            work.bookmarkCount = bookmarkCount;
            work.viewCount = this._getViewCount(work.illustId) ?? work.viewCount;

            // The count may have been cached for a while already.
            work.fetchedAt = this._getFetchedAt(work.illustId) ?? this._now();
        };

        while(works.length > 0)
        {
            let waiting = new Map(works.map((work) => [work.illustId, work]));
            let countWork = (illustId, bookmarkCount) =>
            {
                let work = waiting.get(illustId);
                if(work == null || bookmarkCount == null)
                    return;

                waiting.delete(illustId);
                addCount(work, bookmarkCount);
                if(this._recount != null)
                    this._recount.seen++;
                else
                    this._unsavedCount++;
                this._onStatus();
            };

            let counts = await this._getCounts(works, { signal, onCount: countWork });
            signal?.throwIfAborted();
            for(let illustId of [...waiting.keys()])
                countWork(illustId, counts.get(illustId));

            // If requests aren't stopped, there's a problem with these works.  They're tried again at the end.
            works = [...waiting.values()];
            if(works.length == 0 || !await this._waitWhilePaused({ signal }))
                return;
        }
    }

    // If requests are stopped, wait until they aren't.  Return true if we waited.
    async _waitWhilePaused({ signal })
    {
        let pausedUntil = this._getCountsPausedUntil();
        if(pausedUntil == null)
            return false;

        this._pausedUntil = pausedUntil;
        this._onStatus();
        try {
            await this._sleep(Math.max(0, pausedUntil - this._now()), { signal });
        } finally {
            this._pausedUntil = null;
        }
        signal?.throwIfAborted();
        return true;
    }

    // Load a search page.
    async _loadPage({ tier }, { page, end, signal, retry=false })
    {
        // Don't search for more if we can't count what we find.
        while(await this._waitWhilePaused({ signal }))
            ;
        await this._waitForTurn({ signal });

        if(this._lastPageAt != null)
        {
            let delay = this._lastPageAt + this._config.pageInterval - this._now();
            if(delay > 0)
                await this._sleep(delay, { signal });
        }
        signal?.throwIfAborted();

        this._lastPageAt = this._now();
        return await this._fetchPage({ tier, page, start: this._index.start, end, signal, retry });
    }

    async _saveProgress(works)
    {
        // If this fails, keep these so we'll try to save them again.
        for(let work of works)
            this._worksToSave.set(work.illustId, work);

        this._progress.workCount = this._works.size;
        await this._save({ works: [...this._worksToSave.values()], progress: this._progress });
        this._worksToSave.clear();
        this._onStatus();
    }
}

function sum(values)
{
    return values.reduce((total, value) => total + value, 0);
}
