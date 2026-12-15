// An approximate popularity sort for searches that doesn't need Pixiv Premium.
//
// Users tag popular works with tags like "1000users入り".  We search for each of these along
// with the user's search, most popular first, which gives us popular works for about the same
// number of requests as a regular search.  These tags are only added occasionally and go out of
// date, so we then look up actual bookmark counts and sort by them.
//
// Looking up counts is slow, so this is done in blocks of a few search pages.  Each block is
// sorted exactly, but blocks aren't sorted against each other.  A block becomes one page in the
// data source.  Blocks are only loaded when they're asked for.
//
// After we run out of tags to search for, we look at a few pages of the regular search, to
// find works that haven't been tagged.  This is called the tail.  The "crawl" mode only does this.
//
// If a search has very few results, we don't need any of this and just sort everything.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.

export const popularitySortDefaults = Object.freeze({
    // The users入り tags to search for.  Other numbers are rare enough to not be worth a request.
    tiers: Object.freeze([100000, 50000, 30000, 10000, 5000, 3000, 1000, 500, 300, 100, 50]),

    // The number of search pages in each block.
    blockPages: 2,

    // If a tier has this many pages or less, put the whole thing in one block so it's
    // completely sorted.
    fullTierMaxPages: 3,

    // If a tier ends and the block has fewer works than this, add the next tier to the same block.
    // Stop after maxBlockSearchPages, not counting empty tiers.
    minBlockItems: 48,
    maxBlockSearchPages: 6,

    // If a block has at least minFastBlockItems, don't add another tier to it if we'd have to look
    // up more than maxBlockCounts bookmark counts, so there's something to see quickly.
    minFastBlockItems: 12,
    maxBlockCounts: 40,

    // If limitFirstBlocks is true, also stop loading pages for a block once we'd have to look up more than
    // maxBlockCounts, until we've returned minFastBlockItems works.  There's little or nothing to see until
    // then, so it's more important for these to be fast.  This isn't used for searches that fit in
    // exactMaxPages.
    limitFirstBlocks: true,

    // Don't look up bookmark counts for tiers below this.
    exactMinTier: 0,

    // The block size, and the maximum number of pages of the regular search to look at after the
    // tiers.  We usually don't have any bookmark counts for these, so larger blocks are slow.
    tailBlockPages: 2,
    tailMaxPages: 5,

    // If the whole search has this many pages or less, load all of it in the tail.
    smallMaxPages: 10,

    // If the whole search has this many pages or less, sort it all at once and don't use tiers.
    exactMaxPages: 2,

    // Hide works with fewer bookmarks than this.
    minBookmarks: 0,

    // Stop searching after this many blocks in a row have nothing to show.  This can happen if most
    // works are hidden, and we don't want to load the whole search looking for something.
    maxEmptyBlocks: 10,

    // The block size and maximum number of pages in crawl mode.
    crawlBlockPages: 2,
    crawlMaxPages: 20,

    // Until we find something, request this many tiers at once.  Most searches have nothing in
    // the top few tiers.
    probeTiers: 6,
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

// The ways to order works inside a block.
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

        // How to order works inside each block: one of rankModes.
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
        //     popularWorks,    // optional, see _getPopularWorks
        // }
        fetchPage,

        // Look up bookmark counts: getCounts(works, { signal, onProgress }).  Returns a map from illust
        // IDs to counts, with null for unknown counts.
        getCounts,

        // Return the number of views for an illust ID, after it's been returned by getCounts.
        getViewCount=() => null,

        // This is called with the works in a block before looking up their bookmark counts, not including
        // ones that probably don't have enough bookmarks.
        onBlockGathered=() => { },

        // Return the number of works that getCounts would have to make requests for.
        countUncached=async(works) => works.length,

        // This is called with { type, ... } when there's something to tell the user.
        onStatus=() => { },

        now=() => Date.now(),

        config={},
    })
    {
        this._config = { ...popularitySortDefaults, ...config };
        this._fetchPage = fetchPage;
        this._getCounts = getCounts;
        this._getViewCount = getViewCount;
        this._rank = rank;
        this._now = now;
        this._countUncached = countUncached;
        this._onBlockGathered = onBlockGathered;
        this._onStatus = onStatus;
        this._mode = mode;

        let { tiers, minBookmarks, blockPages, fullTierMaxPages, tailBlockPages, tailMaxPages, crawlBlockPages, crawlMaxPages } = this._config;

        // The list of searches to load, in order.
        this._sources = [];
        this._usingTiers = mode == "hybrid" && useTiers;
        if(this._usingTiers)
        {
            // Works often have more bookmarks than their tag says, so include tiers a bit below the minimum.
            for(let tier of tiers.filter((tier) => tier >= minBookmarks / 2))
                this._sources.push({ tier, blockPages, fullMaxPages: fullTierMaxPages, maxPages: Infinity });
        }

        if(mode == "crawl")
            this._sources.push({ tier: null, blockPages: crawlBlockPages, fullMaxPages: crawlBlockPages, maxPages: crawlMaxPages });
        else if(loadWholeSearch)
            this._sources.push({ tier: null, blockPages: tailBlockPages, fullMaxPages: fullTierMaxPages, maxPages: Infinity });
        else if(tailMaxPages > 0)
            this._sources.push({ tier: null, blockPages: tailBlockPages, fullMaxPages: tailBlockPages, maxPages: tailMaxPages });

        // The next page to load, and the number of pages in that source if we know it.
        this._position = { sourceIdx: 0, page: 1, lastPage: null };

        // True if we've found any works in tiers.
        this._foundTiers = false;

        // True if we've checked the size of the search.  See _checkSearchSize.
        this._checkedSearchSize = false;

        // Illust IDs that we've already returned.
        this._seen = new Set();

        // Search pages that have been requested but not used yet.
        this._pages = new Map();

        this._lastBlock = Promise.resolve();
    }

    // Return the next block of works: [{ illustId, mediaId, createDate, bookmarkCount, viewCount }].
    // Return null if there are no more.
    //
    // If this throws an exception or is aborted, calling it again will retry the same block.
    nextBlock({ signal=null }={})
    {
        // Only load one block at a time.
        let result = this._lastBlock.then(() => this._nextBlock({ signal }));
        this._lastBlock = result.catch(() => { });
        return result;
    }

    async _nextBlock({ signal })
    {
        for(let emptyBlocks = 0; emptyBlocks < this._config.maxEmptyBlocks; ++emptyBlocks)
        {
            signal?.throwIfAborted();

            if(this._mode == "hybrid" && !this._checkedSearchSize)
                await this._checkSearchSize({ signal });

            let block = await this._gatherBlock({ signal });
            if(block == null)
                return null;

            let works = await this._sortBlock(block, { signal });
            signal?.throwIfAborted();

            // Now that the block is finished, move past it.
            this._position = block.nextPosition;
            for(let { illustId } of [...block.works, ...works])
                this._seen.add(illustId);

            // In crawl mode, say how far back we've searched, unless that's everything.
            if(this._mode == "crawl" && (this._position.lastPage != null || block.reachedMaxPages))
                this._onStatus({ type: "coverage", oldestDate: block.oldestDate });

            // If everything in the block was a duplicate or hidden, keep going.
            if(works.length > 0)
                return works;
        }

        this._onStatus({ type: "gave-up" });
        return null;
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
            this._sources = [{ tier: null, blockPages: lastPage, fullMaxPages: lastPage, maxPages: lastPage }];
            this._usingTiers = false;
        }
        else if(tail != null && lastPage <= smallMaxPages)
            tail.maxPages = Math.max(tail.maxPages, lastPage);
    }

    // Load search pages for the next block.  This doesn't change our position.
    async _gatherBlock({ signal })
    {
        let { sourceIdx, page, lastPage } = this._position;
        let works = new Map();

        // The sources in this block, not including empty tiers.
        let sources = [];
        let pagesLoaded = 0;
        let oldestDate = null;
        let reachedMaxPages = false;
        let limitBlock = this._config.limitFirstBlocks && this._seen.size < this._config.minFastBlockItems;

        while(sourceIdx < this._sources.length)
        {
            let source = this._sources[sourceIdx];

            // Don't combine tiers with the regular search, or sorted tiers with unsorted ones.
            if(sources.length > 0 && (source.tier == null || this._isSorted(source) != this._isSorted(sources[0])))
                break;

            if(source.tier == null && this._usingTiers && !this._foundTiers && page == 1)
                this._onStatus({ type: "no-tiers" });

            this._onStatus({ type: "searching", tier: source.tier });

            if(!this._foundTiers && page == 1)
                this._probeTiers(sourceIdx, { signal });

            if(await this._wouldDelayBlock(source, page, works, { signal }))
                break;

            let endPage = null;
            let emptyPages = 0;
            let sourceIsEmpty = true;
            for( ; endPage == null || page <= endPage; ++page)
            {
                let result = await this._getPageWithRetry({ tier: source.tier, page, lastPage, signal });

                // Empty results don't always say how many pages there are, so don't let this decrease.
                lastPage = Math.max(lastPage ?? 1, result.lastPage || 1);
                reachedMaxPages = lastPage > source.maxPages;
                lastPage = Math.min(lastPage, source.maxPages);

                if(endPage == null)
                {
                    let loadAll = page == 1 && lastPage <= source.fullMaxPages;
                    endPage = loadAll? lastPage:Math.min(page + source.blockPages - 1, lastPage);
                }

                if(result.works.length == 0)
                {
                    // Skip a single empty page.  If there are more, assume this is the end.
                    if(++emptyPages == 2)
                        endPage = lastPage = page;
                    continue;
                }

                // If this page would make one of the first blocks slow, leave it for the next block.  Always sort
                // very small searches completely.
                let limitPages = limitBlock && (source.tier != null || lastPage > this._config.exactMaxPages);
                if(limitPages && await this._wouldDelayBlock(source, page, works, { signal }))
                    break;

                pagesLoaded++;
                emptyPages = 0;
                sourceIsEmpty = false;
                oldestDate = result.works[result.works.length-1].createDate;
                if(source.tier != null)
                    this._foundTiers = true;

                for(let work of result.works)
                {
                    if(!work.hidden && !this._seen.has(work.illustId) && !works.has(work.illustId))
                        works.set(work.illustId, { ...work, tier: source.tier });
                }

                // If it's already slow, don't wait for another page.
                if(limitPages && this._isSorted(source) &&
                    await this._countUncached([...works.values()]) > this._config.maxBlockCounts)
                    endPage = page;
            }

            // Always include the regular search, since we may have popular works to add to it.
            if(!sourceIsEmpty || source.tier == null)
                sources.push(source);

            // Stop if there's more left in this source.
            if(page <= lastPage)
                break;

            sourceIdx++;
            page = 1;
            lastPage = null;

            if(works.size >= this._config.minBlockItems || pagesLoaded >= this._config.maxBlockSearchPages)
                break;
        }

        if(sources.length == 0)
            return null;

        return {
            works: [...works.values()],
            sources,
            oldestDate,
            reachedMaxPages,
            nextPosition: { sourceIdx, page, lastPage },
        };
    }

    // Return true if adding a page from source to a block would take too long.  It's better to show something
    // quickly, and put the page in its own block.
    async _wouldDelayBlock(source, page, works, { signal })
    {
        if(works.size < this._config.minFastBlockItems || !this._isSorted(source))
            return false;

        let { works: newWorks } = await this._getPage({ tier: source.tier, page, signal });
        newWorks = newWorks.filter(({ illustId, hidden }) => !hidden && !works.has(illustId));
        if(newWorks.length == 0)
            return false;

        return await this._countUncached([...works.values(), ...newWorks]) > this._config.maxBlockCounts;
    }

    async _sortBlock({ works, sources }, { signal })
    {
        // We'll probably leave out works that are tagged below the minimum.
        let { minBookmarks } = this._config;
        this._onBlockGathered(works.filter(({ tier }) => minBookmarks == 0 || tier >= minBookmarks));

        // If this block isn't sorted, leave it in search order.
        if(!this._isSorted(sources[0]))
            return works.map((work) => ({ ...work, bookmarkCount: null, viewCount: null }));

        let popularWorks = await this._getPopularWorks({ signal });
        let blockIds = new Set(works.map(({ illustId }) => illustId));
        popularWorks = popularWorks.filter(({ illustId, hidden }) => !hidden && !this._seen.has(illustId) && !blockIds.has(illustId));

        let tiers = sources.map(({ tier }) => tier);
        let counts = await this._getCounts([...works, ...popularWorks], {
            signal,
            onProgress: (progress) => this._onStatus({ type: "counting", tiers, ...progress }),
        });

        // Only include popular works if they belong in this block.  If they don't, they'll
        // be included in a later one.
        let lowestTier = sources[sources.length-1].tier ?? 0;
        popularWorks = popularWorks.filter(({ illustId }) => counts.get(illustId) >= lowestTier);

        works = [...works, ...popularWorks].map((work) => ({
            ...work,
            bookmarkCount: counts.get(work.illustId) ?? null,
            viewCount: this._getViewCount(work.illustId) ?? null,
        }));

        // If we couldn't get a count, we don't know if it has enough bookmarks, so don't hide it.
        works = works.filter(({ bookmarkCount }) => bookmarkCount == null || bookmarkCount >= minBookmarks);

        // Put newer works first if they're the same.
        let now = this._now();
        let sortKeys = new Map(works.map((work) => [work, getRankValue(work, { rank: this._rank, now })]));
        works.sort((lhs, rhs) => sortKeys.get(rhs) - sortKeys.get(lhs) || Number(rhs.illustId) - Number(lhs.illustId));
        return works;
    }

    _isSorted({ tier })
    {
        return tier == null || tier >= this._config.exactMinTier;
    }

    // The regular search includes a few popular works.  These are useful since they're often
    // missing users入り tags.
    async _getPopularWorks({ signal })
    {
        if(!this._usingTiers)
            return [];

        if(this._popularWorks == null)
        {
            let { popularWorks } = await this._getPage({ tier: null, page: 1, signal });

            // Works can be listed more than once.
            let worksById = new Map((popularWorks ?? []).map((work) => [work.illustId, work]));
            this._popularWorks = [...worksById.values()];
        }
        return this._popularWorks;
    }

    // Start loading the next few tiers.
    _probeTiers(sourceIdx, { signal })
    {
        for(let { tier } of this._sources.slice(sourceIdx, sourceIdx + this._config.probeTiers))
        {
            if(tier != null)
                this._getPage({ tier, page: 1, signal });
        }
    }

    // Load a search page.  If it's empty but there should be more pages after it, try again once, in case
    // it was a temporary problem.
    async _getPageWithRetry({ tier, page, lastPage, signal })
    {
        let result = await this._getPage({ tier, page, signal });
        if(result.works.length > 0 || page >= Math.max(lastPage ?? 1, result.lastPage || 1))
            return result;

        return await this._getPage({ tier, page, signal, retry: true });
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
