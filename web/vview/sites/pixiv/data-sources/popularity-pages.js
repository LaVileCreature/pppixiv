// This connects PopularitySort to a data source.  It looks up bookmark counts, shows progress, and
// returns each sorted block as a page of results.
import KeyStorage from '/vview/misc/key-storage.js';
import BookmarkCounts from '/vview/misc/bookmark-counts.js';
import PopularitySort, { getRankLabel, rankModes } from '/vview/sites/pixiv/data-sources/popularity-sort.js';
import { helpers } from '/vview/misc/helpers.js';

// This is shared by everything, so it all uses the same cache and rate limiting.
let _bookmarkCounts = null;
function getBookmarkCounts()
{
    const rateKey = "ppixiv-bookmark-count-rate";
    _bookmarkCounts ??= new BookmarkCounts({
        fetch: (...args) => (window.realFetch ?? window.fetch)(...args),
        sleep: (ms, options) => helpers.other.sleep(ms, options),
        storage: new KeyStorage("ppixiv-bookmark-counts"),

        // Pixiv limits requests by IP, so share this between tabs.
        rateStorage: {
            load: () => JSON.parse(localStorage.getItem(rateKey)),
            save: (state) => localStorage.setItem(rateKey, JSON.stringify(state)),
        },

        // If the user has viewed the image, we already know its counts.
        getKnownCounts: (illustId) => {
            let mediaId = helpers.mediaId.fromIllustId(illustId);
            return ppixiv.mediaCache.getMediaInfoSync(mediaId, { full: true });
        },
    });
    return _bookmarkCounts;
}

// Return the way the user wants to order works inside blocks.  This is in the hash, so it's not sent
// to Pixiv.
function getRank(dataSource)
{
    let rank = dataSource.args.hash.get("rank");
    return rankModes.includes(rank)? rank:"bookmarks";
}

// Set up a dropdown to choose how works are ordered.
export function setupRankDropdown(dataSource, button)
{
    dataSource.setupDropdown(button, [{
        createOptions: { label: "Bookmarks",         popup: "Most bookmarks first", dataset: { default: true } },
        setupOptions: { fields: {"#rank": null} },
    }, {
        createOptions: { label: "Bookmarks per day", popup: "Works that are getting bookmarks quickly", dataset: { shortLabel: "Per day" } },
        setupOptions: { fields: {"#rank": "day"} },
    }, {
        createOptions: { label: "Bookmarks per view", popup: "Works that are bookmarked by most people who see them", dataset: { shortLabel: "Per view" } },
        setupOptions: { fields: {"#rank": "view"} },
    }]);
}

export default class PopularityPages
{
    constructor({
        dataSource,

        // Load a search page.  This has the same arguments as PopularitySort's fetchPage.  Media info must be
        // registered for the results.  Returns { mediaIds, popularMediaIds, lastPage }.
        fetchPage,

        // Return true if a work should be left out, in addition to ones that are always hidden.
        isHidden=(mediaInfo) => false,

        // Other options for PopularitySort.
        ...sortOptions
    })
    {
        this._dataSource = dataSource;
        this._isHidden = isHidden;
        this._abort = new AbortController();
        this._works = new Map();
        this._rank = getRank(dataSource);

        // Pixiv added view counts later, so some saved counts don't have them.
        let needViews = this._rank == "view";

        this._sort = new PopularitySort({
            ...sortOptions,
            rank: this._rank,
            fetchPage: async(args) => {
                let { mediaIds, popularMediaIds=[], lastPage } = await fetchPage(args);
                await ppixiv.seenWorks.loaded;
                return {
                    works: this._getWorks(mediaIds),
                    popularWorks: this._getWorks(popularMediaIds),
                    lastPage,
                };
            },
            getCounts: (works, options) => getBookmarkCounts().getMany(works, { ...options, needViews }),
            countUncached: (works) => getBookmarkCounts().countUncached(works, { needViews }),
            getViewCount: (illustId) => getBookmarkCounts().getViewCount(illustId),
            onBlockGathered: (works) => this._preloadThumbnails(works),
            onStatus: (status) => this._showStatus(status),
        });
    }

    // Stop any loading that's in progress.  If the page is needed later, it'll continue where it was.
    interrupt()
    {
        this._abort.abort();
        this._abort = new AbortController();
    }

    // Load the next block, and return it as a data source result.
    async loadPage()
    {
        let { signal } = this._abort;
        try {
            let works = await this._sort.nextBlock({ signal });

            // If requests are paused, always say so, even if there's nothing to show.
            let pausedUntil = getBookmarkCounts().pausedUntil;
            if(pausedUntil != null)
            {
                let time = new Date(pausedUntil).toLocaleTimeString();
                this.showMessage(`Pixiv is limiting requests.  Bookmark counts are paused until ${time}.`);
            }

            if(works == null)
                return;

            for(let work of works)
                this._works.set(work.mediaId, work);

            return { mediaIds: works.map(({ mediaId }) => mediaId) };
        } catch(e) {
            // If we were interrupted, make sure this is an AbortError, so the page is loaded again if it's
            // needed later.  PopularitySort will continue with the same block.
            signal.throwIfAborted();
            throw e;
        } finally {
            this._hideProgress();
        }
    }

    // Return the text to show on a thumbnail, or null if there isn't any.
    getThumbnailLabel(mediaId)
    {
        let work = this._works.get(mediaId);
        return work && getRankLabel(work, { rank: this._rank });
    }

    // Get works for PopularitySort from media info that's already registered.
    _getWorks(mediaIds)
    {
        let viewingUserId = this._dataSource.viewingUserId;
        let isHiddenBySettings = ppixiv.muting.getHiddenFilter({ viewingUserId });
        let works = [];
        for(let mediaId of mediaIds)
        {
            let mediaInfo = ppixiv.mediaCache.getMediaInfoSync(mediaId, { full: false });
            if(mediaInfo == null)
                continue;

            let { illustId, createDate, tagList, userId } = mediaInfo;
            works.push({
                illustId, mediaId, createDate,

                // Leave out muted works, so we don't look up bookmark counts for them.  If we're viewing an
                // artist, only do this for muted tags.
                hidden: ppixiv.muting.anyTagMuted(tagList) != null ||
                    (ppixiv.muting.isUserIdMuted(userId) && userId != viewingUserId) ||
                    isHiddenBySettings?.(mediaInfo) ||
                    this._isHidden(mediaInfo),
            });
        }
        return works;
    }

    // Start loading thumbnails for a block while we're looking up its bookmark counts, so they're ready
    // when it's displayed.
    _preloadThumbnails(works)
    {
        // If the user is viewing an image, don't slow it down.
        if(!this._dataSource.active || ppixiv.app.getDisplayedScreen() != "search")
            return;

        let { signal } = this._abort;
        for(let { mediaId } of works)
        {
            let url = ppixiv.mediaCache.getMediaInfoSync(mediaId, { full: false })?.previewUrls[0];
            if(url == null)
                continue;

            let img = document.createElement("img");
            img.src = url;

            // This cancels the image if the search is interrupted.
            helpers.other.waitForImageLoad(img, signal);
        }
    }

    _showStatus({ type, tier, tiers, done, total, cooldownUntil, oldestDate })
    {
        if(type == "no-tiers")
            this.showMessage("No works are tagged as popular.  Sorting recent works instead.");
        else if(type == "coverage")
            this.showMessage(`Sorted works back to ${new Date(oldestDate).toLocaleDateString()}`);
        else if(type == "gave-up")
            this.showMessage("Stopped searching, since all of the recent results were hidden by filters");
        else if(type == "searching")
            this._showProgress(tier? `Searching ${tier}+ bookmarks...`:"Searching recent works...");
        else if(type == "counting" && cooldownUntil != null)
        {
            let time = new Date(cooldownUntil).toLocaleTimeString();
            this._showProgress(`Waiting for Pixiv until ${time}: ${done} / ${total}`);
        }
        else if(type == "counting" && done < total)
        {
            let label = tiers[0] == null? "recent works":`${tiers[tiers.length-1]}+ bookmarks`;
            this._showProgress(`Sorting ${label}: ${done} / ${total}`);
        }
    }

    // Show a regular message.
    showMessage(message)
    {
        if(this._dataSource.active)
            ppixiv.message.show(message);
    }

    // Show our progress.  This stays until _hideProgress is called.
    _showProgress(message)
    {
        // Don't show this on top of images, or replace other messages.
        if(!this._dataSource.active || ppixiv.app.getDisplayedScreen() != "search")
            return;
        if(ppixiv.message.currentMessage != null && ppixiv.message.currentMessage != this._progressMessage)
            return;

        // This is called for each request, so don't update too often.
        let now = Date.now();
        if(ppixiv.message.currentMessage != null && now < this._nextProgressAt)
            return;

        this._nextProgressAt = now + 500;
        this._progressMessage = message;
        ppixiv.message.show(message, { timeout: null });
    }

    _hideProgress()
    {
        if(this._progressMessage != null && ppixiv.message.currentMessage == this._progressMessage)
            ppixiv.message.hide();
        this._progressMessage = null;
    }
}
