// An approximate popularity sort for searches that doesn't need Pixiv Premium.
//
// Users tag popular works with tags like "1000users入り".  We search for each of these along
// with the user's search, most popular first, which gives us popular works for about the same
// number of requests as a regular search.  These tags are only added occasionally and go out of
// date, so we then look up the actual bookmark count of every work we find, and sort all of them.
//
// Looking up counts is slow, so this keeps going in the background, and reports everything it has
// sorted so far as it goes.  The order is always exact for the works that have been counted.  A work
// that's counted later is put where it belongs, which can be above works that were already shown.
//
// After we run out of tags to search for, we look at a few pages of the regular search, to
// find works that haven't been tagged.  This is called the tail.  The "crawl" mode only does this.
//
// If a search has very few results, we don't need any of this and just sort everything.
//
// Works that are already in a popularity index are shown right away.  If the index has everything that a tag
// would find, we only need to look for works that are newer than the index.  See popularity-index.js.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.

export const popularitySortDefaults = Object.freeze({
    // The users入り tags to search for.  Other numbers are rare enough to not be worth a request.
    tiers: Object.freeze([100000, 50000, 30000, 10000, 5000, 3000, 1000, 500, 300, 100, 50]),

    // The maximum number of pages of the regular search to look at after the tiers.  We usually don't
    // have bookmark counts for these, and there can be far too many to look at all of them.
    tailMaxPages: 5,

    // If the whole search has this many pages or less, load all of it in the tail.
    smallMaxPages: 10,

    // If the whole search has this many pages or less, sort all of it and don't use tiers.
    exactMaxPages: 2,

    // Hide works with fewer bookmarks than this.
    minBookmarks: 0,

    // The maximum number of pages in crawl mode.
    crawlMaxPages: 20,

    // Until we find something, request this many tiers at once.  Most searches have nothing in
    // the top few tiers.
    probeTiers: 6,

    // Stop searching after this many search pages in a row only have hidden works.  This can happen if
    // most works are hidden, and we don't want to load the whole search looking for something.
    maxHiddenPages: 20,

    // Stop searching after this many empty search pages in a row.
    maxEmptyPages: 2,

    // Report results once this many works are counted or a search page is finished, then at most
    // once per updateInterval.
    firstUpdateItems: 12,
    updateInterval: 1500,

    // Works from an index can have old counts.  Count this many of the first ones again.
    recountKnownWorks: 120,
});

// Return the search for a tier.  Pixiv applies this to the whole search, even if it contains "or".
export function getTierSearch(tags, tier)
{
    return `${tags.trim()} ${tier}users入り`;
}

// If tiers can't be used with a search, return the reason.  Otherwise, return null.
//
// "already-tiered" searches only return popular works to begin with, so they should be searched completely.
export function getTiersUnsupportedReason({ tags, searchMode })
{
    if(searchMode == "tc")
        return "title-search";
    if(/\d+users入り/.test(tags))
        return "already-tiered";

    // Exact tag searches only match the plain users入り tags, and most works have tags like "TAG1000users入り".
    // We search for regular tags and check the results with hasExactTags instead, but it only handles simple
    // searches.
    if(searchMode == "tag_full" && /(^|[\s　])or([\s　]|$)|[()]/i.test(tags))
        return "exact-groups";
    return null;
}

// Return true if a work has every tag in a search.  Tags that start with "-" are ignored, since Pixiv
// has already left those out.
export function hasExactTags(workTags, search)
{
    let normalize = (tag) => tag.normalize("NFKC").toLowerCase();
    workTags = new Set(workTags.map(normalize));
    return search.split(/[\s　]+/).every((tag) => tag == "" || tag.startsWith("-") || workTags.has(normalize(tag)));
}

// The ways to order works.
export const rankModes = Object.freeze(["bookmarks", "day", "view"]);

// Return the number to sort a work by.  Works with unknown counts are guessed from their tag.
//
// Bookmarks per day assumes that works are at least a day old, so new works with a few bookmarks don't
// go to the top.  Bookmarks per view pulls works with few views towards a normal amount for the same reason.
export function getRankValue({ bookmarkCount, viewCount, createDate, tier }, { rank="bookmarks", now=Date.now() }={})
{
    if(rank == "view")
    {
        if(bookmarkCount == null || viewCount == null)
            return 0;

        const typicalRate = 0.05, smoothing = 2000;
        return (bookmarkCount + typicalRate*smoothing) / (viewCount + smoothing);
    }

    let bookmarks = bookmarkCount ?? tier ?? 0;
    if(rank == "day")
    {
        // This is NaN if we don't have a valid date.
        let days = (now - Date.parse(createDate)) / (24*60*60*1000);
        return bookmarks / Math.max(days || 1, 1);
    }

    return bookmarks;
}

// Return the text to show on a work's thumbnail, or null if we don't have its count.
export function getRankLabel({ bookmarkCount, viewCount, createDate }, { rank="bookmarks", now=Date.now() }={})
{
    if(bookmarkCount == null)
        return null;

    if(rank == "view" && viewCount > 0)
        return `${(100 * bookmarkCount / viewCount).toFixed(1)}%`;

    if(rank == "day")
    {
        let perDay = getRankValue({ bookmarkCount, createDate }, { rank, now });
        return `${perDay >= 10? Math.round(perDay).toLocaleString():perDay.toFixed(1)}/day`;
    }

    return bookmarkCount.toLocaleString();
}


export default class PopularitySort
{
    constructor({
        // "hybrid" or "crawl"
        mode,

        // If false, only use the regular search, even in hybrid mode.
        useTiers=true,

        // If true, load the whole regular search after the tiers, and not just tailMaxPages.
        loadWholeSearch=false,

        // If false, only use tiers.  This is for searches without any tags, which don't work without them.
        useRegularSearch=true,

        // Get works that are already counted, and what doesn't need to be searched for because of that:
        //
        // {
        //     works: [{
        //         illustId, mediaId, createDate, tier, bookmarkCount, viewCount,
        //         expired,     // true if the count is old
        //     }],
        //     sources,         // a Map from tiers to { knownUntil, skip }.  The regular search is null.
        // }
        //
        // We have everything in a source that was posted before knownUntil.  If skip is true, we have
        // everything in it.
        getKnownWorks=async({ signal }) => ({ works: [], sources: new Map() }),

        // How to order works: one of rankModes.
        rank="bookmarks",

        // Load a search page: fetchPage({ tier, page, signal, retry }).  If tier is null, load the regular
        // search.  If retry is true, we've already loaded this page and didn't get what we expected.  Returns:
        //
        // {
        //     works: [{
        //         illustId, mediaId, createDate,
        //         hidden,      // if true, don't include this work in results
        //     }],
        //     lastPage,
        //     isEmpty,         // optional, false if works is only empty because we filtered its results
        //     popularWorks,    // optional, see _getPopularWorks
        // }
        fetchPage,

        // Look up bookmark counts: getCounts(works, { signal, onProgress, onCount }).  Returns a map from illust
        // IDs to counts, with null for unknown counts.  It can call onCount(illustId, count) as each count is
        // available, so results can be shown sooner.
        getCounts,

        // Return the number of views for an illust ID, after it's been returned by getCounts.
        getViewCount=() => null,

        // If bookmark counts can't be requested right now, return the time they can be, otherwise null.
        // Once we have something to show, we wait instead of searching more pages that we can't count.
        getCountsPausedUntil=() => null,

        // This is called with { type, ... } when there's something to tell the user.
        onStatus=() => { },

        now=() => Date.now(),

        // sleep(ms, { signal }) rejects if signal is aborted.
        sleep=(ms, { signal }={}) => new Promise((resolve, reject) => {
            let timer = setTimeout(resolve, ms);
            signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
        }),

        config={},
    })
    {
        this._config = { ...popularitySortDefaults, ...config };
        this._fetchPage = fetchPage;
        this._getCounts = getCounts;
        this._getViewCount = getViewCount;
        this._getCountsPausedUntil = getCountsPausedUntil;
        this._getKnownWorks = getKnownWorks;
        this._useRegularSearch = useRegularSearch;
        this._rank = rank;
        this._now = now;
        this._sleep = sleep;
        this._onStatus = onStatus;
        this._mode = mode;

        let { tiers, minBookmarks, tailMaxPages, crawlMaxPages } = this._config;

        // The list of searches to load, in order.
        this._sources = [];
        this._usingTiers = mode == "hybrid" && useTiers;
        if(this._usingTiers)
        {
            // Works often have more bookmarks than their tag says, so include tiers a bit below the minimum.
            for(let tier of tiers.filter((tier) => tier >= minBookmarks / 2))
                this._sources.push({ tier, maxPages: Infinity });
        }

        let regularMaxPages = mode == "crawl"? crawlMaxPages:loadWholeSearch? Infinity:tailMaxPages;
        if(useRegularSearch && regularMaxPages > 0)
            this._sources.push({ tier: null, maxPages: regularMaxPages });

        // The next page to load, the number of pages in that source if we know it, and the number of empty
        // pages in a row we've seen in it.
        this._position = { sourceIdx: 0, page: 1, lastPage: null };

        // True if we've found any works in tiers.
        this._foundTiers = false;

        // True once we've added works that were already counted.  See _addKnownWorks.
        this._addedKnownWorks = false;

        // Works from _addKnownWorks with old counts that we haven't counted again yet.
        this._expiredWorks = [];

        // True if we've checked the size of the search.  See _checkSearchSize.
        this._checkedSearchSize = false;

        // True once we've counted the popular works in the regular search.  See _getPopularWorks.
        this._countedPopularWorks = false;

        // True once we've tried works with unknown counts again.
        this._retriedUnknownCounts = false;

        // The number of search pages in a row that only had hidden works, and that only had works that aren't in
        // this search.
        this._hiddenPages = 0;
        this._filteredPages = 0;

        // In crawl mode, the date of the oldest work we've looked at, and whether we stopped before the end.
        this._oldestDate = null;
        this._reachedMaxPages = false;

        // Every work that's been counted, by illust ID, and the same works sorted.  _sorted is null if it
        // needs to be sorted again.
        this._works = new Map();
        this._sorted = null;

        // Search pages that have been requested.
        this._pages = new Map();

        // Reporting results.  See _report.
        this._onUpdate = null;
        this._changed = false;
        this._reportedAny = false;
        this._lastReportAt = null;

        this._finished = false;
        this._lastRun = Promise.resolve();
    }

    // Return true if everything has been found and counted.
    get finished() { return this._finished; }

    // Return true if we've counted any works, even if they don't have enough bookmarks.
    get foundAnyWorks() { return this._works.size > 0; }

    // Return every work that's been counted so far, best first: [{ illustId, mediaId, createDate, tier,
    // bookmarkCount, viewCount }].  Works with unknown counts are ranked by their tag.
    get works()
    {
        if(this._sorted == null)
        {
            // If we couldn't get a count, we don't know if it has enough bookmarks, so don't hide it.
            let { minBookmarks } = this._config;
            let works = [...this._works.values()].filter(({ bookmarkCount }) => bookmarkCount == null || bookmarkCount >= minBookmarks);

            // Put newer works first if they're the same.
            let now = this._now();
            let sortKeys = new Map(works.map((work) => [work, getRankValue(work, { rank: this._rank, now })]));
            works.sort((lhs, rhs) => sortKeys.get(rhs) - sortKeys.get(lhs) || Number(rhs.illustId) - Number(lhs.illustId));
            this._sorted = works;
        }

        return this._sorted;
    }

    // Find and count everything.  onUpdate(works, { finished }) is called with this.works as results come
    // in, and once more when we're finished.  This returns when everything has been counted.
    //
    // If this throws an exception or is aborted, calling it again continues where it stopped.
    run({ signal=null, onUpdate=() => { } }={})
    {
        // Only run once at a time.
        let result = this._lastRun.then(() => this._run({ signal, onUpdate }));
        this._lastRun = result.catch(() => { });
        return result;
    }

    async _run({ signal, onUpdate })
    {
        this._onUpdate = onUpdate;
        try {
            signal?.throwIfAborted();
            if(!this._finished)
                await this._runInner({ signal });

            this._report({ force: true });
        } finally {
            this._onUpdate = null;
        }
    }

    async _runInner({ signal })
    {
        // Show works we already have first.
        if(!this._addedKnownWorks)
            await this._addKnownWorks({ signal });

        if(this._mode == "hybrid" && this._useRegularSearch && !this._checkedSearchSize)
            await this._checkSearchSize({ signal });

        // Update old counts of works near the top.
        if(this._expiredWorks.length > 0)
        {
            await this._countWorks(this._expiredWorks, { signal });
            this._expiredWorks = [];
        }

        // The regular search includes a few popular works, which are often missing users入り tags.
        if(!this._countedPopularWorks)
        {
            let popularWorks = await this._getPopularWorks({ signal });
            await this._countWorks(popularWorks.filter(({ hidden, illustId }) => !hidden && !this._works.has(illustId)), { signal });
            this._countedPopularWorks = true;
        }

        while(this._position.sourceIdx < this._sources.length)
            await this._loadNextPage({ signal });

        // Try works whose counts we couldn't get once more, in case it was a temporary problem.  If counts
        // are paused, _waitForCounts does this when they continue.
        if(!this._retriedUnknownCounts)
        {
            if(!await this._waitForCounts({ signal }))
                await this._countUnknownWorks({ signal });
            this._retriedUnknownCounts = true;
        }

        // In crawl mode, say how far back we've searched, unless that's everything.
        if(this._mode == "crawl" && this._reachedMaxPages && this._oldestDate != null)
            this._onStatus({ type: "coverage", oldestDate: this._oldestDate });

        this._finished = true;
        this._changed = true;
    }

    // Add works that were already counted, and skip searches that wouldn't find anything else.
    async _addKnownWorks({ signal })
    {
        let { works, sources } = await this._getKnownWorks({ signal });
        signal?.throwIfAborted();
        this._addedKnownWorks = true;

        let expired = new Set();
        for(let { expired: isExpired, ...work } of works)
        {
            this._works.set(work.illustId, work);
            if(isExpired)
                expired.add(work.illustId);
        }

        // If we have everything in the regular search, it has everything that tiers would find.
        if(sources.has(null) && this._useRegularSearch)
            this._sources = [{ tier: null, maxPages: Infinity }];

        this._sources = this._sources.filter(({ tier }) => !sources.get(tier)?.skip);
        for(let source of this._sources)
            source.knownUntil = sources.get(source.tier)?.knownUntil ?? null;

        if(works.length == 0)
            return;

        this._sorted = null;
        this._changed = true;
        this._foundTiers = true;
        this._expiredWorks = this.works.slice(0, this._config.recountKnownWorks).filter(({ illustId }) => expired.has(illustId));

        // There can be a lot of these.  Store them in order, so sorting them again is fast.
        this._works = new Map([...this.works, ...this._works.values()].map((work) => [work.illustId, work]));
        this._report({ force: true });
    }

    // Use the size of the regular search to decide what to load.
    async _checkSearchSize({ signal })
    {
        // Start loading tiers at the same time, since we'll usually need them.
        if(this._usingTiers)
            this._probeTiers(0, { signal });

        // If this fails, searches probably aren't working at all, so don't try to continue.
        let { lastPage } = await this._getPage({ tier: null, page: 1, signal });
        this._checkedSearchSize = true;

        let { exactMaxPages, smallMaxPages } = this._config;
        let tail = this._sources.find(({ tier }) => tier == null);
        if(lastPage <= exactMaxPages)
        {
            this._sources = [{ tier: null, maxPages: lastPage }];
            this._usingTiers = false;
        }
        else if(tail != null && tail.knownUntil == null && lastPage <= smallMaxPages)
            tail.maxPages = Math.max(tail.maxPages, lastPage);
    }

    // Load the next search page and count its works, then move past it.
    async _loadNextPage({ signal })
    {
        let { sourceIdx, page, lastPage, emptyPages=0 } = this._position;
        let source = this._sources[sourceIdx];

        if(page == 1 && source.tier == null && this._usingTiers && !this._foundTiers)
            this._onStatus({ type: "no-tiers" });
        if(page == 1 && !this._foundTiers)
            this._probeTiers(sourceIdx, { signal });

        // Don't search for more if we can't count what we find.
        await this._waitForCounts({ signal });

        this._onStatus({ type: "searching", tier: source.tier });
        let result = await this._getPageWithRetry({ tier: source.tier, page, lastPage, signal });

        // Empty results don't always say how many pages there are, so don't let this decrease.
        lastPage = Math.max(lastPage ?? 1, result.lastPage || 1);
        let reachedMaxPages = lastPage > source.maxPages;
        lastPage = Math.min(lastPage, source.maxPages);

        if(result.works.length == 0)
        {
            // Skip a single empty page.  If there are more, assume this is the end.  If there were works that
            // aren't in this search, there are probably more after them, so keep looking for longer.
            if(this._isEmpty(result))
                emptyPages++;
            else
            {
                emptyPages = 0;
                this._filteredPages++;
            }

            if(emptyPages == this._config.maxEmptyPages || this._filteredPages >= this._config.maxHiddenPages)
                lastPage = page;
        }
        else
        {
            emptyPages = this._filteredPages = 0;
            if(source.tier != null)
                this._foundTiers = true;

            if(source.tier == null)
            {
                this._oldestDate = result.works[result.works.length-1].createDate;
                this._reachedMaxPages = reachedMaxPages;
            }

            // Stop if we already have everything before this.
            if(source.knownUntil != null && Date.parse(result.works.at(-1).createDate) < source.knownUntil)
                lastPage = page;

            let visible = result.works.filter(({ hidden }) => !hidden);
            this._hiddenPages = visible.length == 0? this._hiddenPages + 1:0;

            // Count works that we haven't seen yet.  A work can be listed more than once.
            let newWorks = new Map();
            for(let work of visible)
            {
                if(!this._works.has(work.illustId))
                    newWorks.set(work.illustId, { ...work, tier: source.tier });
            }

            await this._countWorks([...newWorks.values()], { signal });
        }

        // Now that this page is finished, move past it.
        if(page < lastPage)
            this._position = { sourceIdx, page: page + 1, lastPage, emptyPages };
        else
            this._position = { sourceIdx: sourceIdx + 1, page: 1, lastPage: null };

        // Stop if everything we're finding is hidden.
        if(this._hiddenPages >= this._config.maxHiddenPages)
        {
            this._onStatus({ type: "gave-up" });
            this._position = { sourceIdx: this._sources.length, page: 1, lastPage: null };
        }

        this._report({ pageFinished: true });
    }

    // Look up counts for works, and add them to the results.  If a work was already counted, it's replaced.
    async _countWorks(works, { signal })
    {
        if(works.length == 0)
            return;

        let waiting = new Map(works.map((work) => [work.illustId, work]));
        let addCount = (illustId, bookmarkCount) =>
        {
            let work = waiting.get(illustId);
            if(work == null)
                return;

            waiting.delete(illustId);

            // If we couldn't get a count, we may still have an older one.
            this._works.set(illustId, {
                ...work,
                bookmarkCount: bookmarkCount ?? work.bookmarkCount ?? null,
                viewCount: this._getViewCount(illustId) ?? work.viewCount ?? null,
            });
            this._sorted = null;
            this._changed = true;
            this._report();
        };

        let counts = await this._getCounts(works, {
            signal,
            onCount: addCount,
            onProgress: ({ cooldownUntil }) => this._onStatus({
                type: "counting",
                counted: this._works.size,
                found: this._works.size + waiting.size,
                cooldownUntil,
            }),
        });
        signal?.throwIfAborted();

        // Add anything that wasn't reported with onCount.
        for(let illustId of [...waiting.keys()])
            addCount(illustId, counts.get(illustId));
    }

    // Call onUpdate if anything has changed.  Unless force is true, this waits for a few works or the end of
    // a search page the first time, and then waits for updateInterval between updates.
    _report({ force=false, pageFinished=false }={})
    {
        if(!this._changed && !force)
            return;

        let now = this._now();
        if(!force)
        {
            if(!this._reportedAny && !pageFinished && this._works.size < this._config.firstUpdateItems)
                return;
            if(this._reportedAny && now - this._lastReportAt < this._config.updateInterval)
                return;
        }

        this._changed = false;
        this._reportedAny = true;
        this._lastReportAt = now;
        this._onUpdate?.(this.works, { finished: this._finished });
    }

    // If bookmark counts are paused, report what we have and wait until they aren't, then count the works
    // we couldn't count while they were paused.  Return true if we waited.
    //
    // If we have nothing to show yet, don't wait, so results are shown right away, ranked by their tags.
    async _waitForCounts({ signal })
    {
        let pausedUntil = this._getCountsPausedUntil();
        if(pausedUntil == null || this._works.size == 0)
            return false;

        this._report({ force: this._changed });
        this._onStatus({ type: "paused", until: pausedUntil });

        // Some sleep functions don't notice if signal was already aborted.
        signal?.throwIfAborted();
        await this._sleep(Math.max(0, pausedUntil - this._now()), { signal });
        await this._countUnknownWorks({ signal });
        return true;
    }

    // Try to count works whose counts we don't have.
    async _countUnknownWorks({ signal })
    {
        let unknown = [...this._works.values()].filter(({ bookmarkCount }) => bookmarkCount == null);
        await this._countWorks(unknown, { signal });
    }

    // The regular search includes a few popular works.  These are useful since they're often
    // missing users入り tags.
    async _getPopularWorks({ signal })
    {
        if(!this._usingTiers || !this._useRegularSearch)
            return [];

        let { popularWorks } = await this._getPage({ tier: null, page: 1, signal });

        // Works can be listed more than once.
        let worksById = new Map((popularWorks ?? []).map((work) => [work.illustId, { ...work, tier: null }]));
        return [...worksById.values()];
    }

    // Start loading the next few tiers.
    _probeTiers(sourceIdx, { signal })
    {
        for(let { tier } of this._sources.slice(sourceIdx, sourceIdx + this._config.probeTiers))
        {
            if(tier != null)
                this._getPage({ tier, page: 1, signal }).catch(() => { });
        }
    }

    // Load a search page.  If it's empty but there should be more pages after it, try again once, in case
    // it was a temporary problem.
    async _getPageWithRetry({ tier, page, lastPage, signal })
    {
        let result = await this._getPage({ tier, page, signal });
        if(!this._isEmpty(result) || page >= Math.max(lastPage ?? 1, result.lastPage || 1))
            return result;

        return await this._getPage({ tier, page, signal, retry: true });
    }

    // Return true if a search page was empty, and not just because none of its works are in this search.
    _isEmpty({ works, isEmpty=works.length == 0 })
    {
        return isEmpty;
    }

    // Load a search page, or return the existing request if we've already started it.
    _getPage({ tier, page, signal, retry=false })
    {
        let key = `${tier}/${page}`;
        let entry = this._pages.get(key);

        // Ignore requests that were cancelled.
        if(entry != null && !retry && (entry.finished || !entry.signal?.aborted))
            return entry.promise;

        entry = { signal, finished: false, promise: this._fetchPage({ tier, page, signal, retry }) };
        this._pages.set(key, entry);
        entry.promise.then(() => {
            entry.finished = true;
        }, () => {
            // Forget failed requests, so they can be retried.
            if(this._pages.get(key) == entry)
                this._pages.delete(key);
        });
        return entry.promise;
    }
}
