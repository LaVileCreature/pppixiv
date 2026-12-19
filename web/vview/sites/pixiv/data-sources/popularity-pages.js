// This connects PopularitySort to a data source.  It sorts in the background, shows progress, and updates
// the data source's results as works are counted.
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

// Return the way the user wants to order works.  This is in the hash, so it's not sent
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

// The number of works in each page of results.  These aren't Pixiv's pages, so this can be anything.
const worksPerPage = 60;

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
        this._rank = getRank(dataSource);

        // The sorted results so far, and the same works by media ID.
        this._works = [];
        this._worksByMediaId = new Map();

        // The sort that's running in the background, as { signal }, or null if it isn't running.
        this._running = null;

        // If sorting stopped with an error, the error.
        this._error = null;

        // Functions to call when results change, or sorting stops.
        this._listeners = new Set();

        // What we're searching for, for progress messages.
        this._searching = null;

        // A status that changes the message shown when sorting finishes.  See _showStatus.
        this._finishedStatus = null;

        // Pixiv added view counts later, so some saved counts don't have them.
        let needViews = this._rank == "view";

        let bookmarkCounts = getBookmarkCounts();
        this._sort = new PopularitySort({
            ...sortOptions,
            rank: this._rank,
            fetchPage: async(args) => {
                let { mediaIds, popularMediaIds=[], lastPage } = await fetchPage(args);
                return {
                    works: this._getWorks(mediaIds),
                    popularWorks: this._getWorks(popularMediaIds),
                    lastPage,
                };
            },
            getCounts: (works, options) => bookmarkCounts.getMany(works, { ...options, needViews }),
            getViewCount: (illustId) => bookmarkCounts.getViewCount(illustId),
            getCountsPausedUntil: () => bookmarkCounts.pausedUntil,
            onStatus: (status) => this._showStatus(status),
            sleep: (ms, options) => helpers.other.sleep(ms, options),
        });
    }

    // Start sorting in the background, or continue where we stopped.  This keeps going until everything is
    // sorted or interrupt() is called.
    start()
    {
        if(this._sort.finished || this._running != null)
            return;

        let { signal } = this._abort;
        let running = this._running = { signal };
        this._error = null;

        (async() => {
            try {
                await this._sort.run({ signal, onUpdate: (works) => this._update(works) });
            } catch(e) {
                if(!signal.aborted)
                {
                    console.error("Popularity sort stopped:", e);
                    this._error = e;

                    // If nothing is waiting for results, say why sorting stopped.  Otherwise, the error is
                    // shown when the page fails.
                    if(this._listeners.size == 0)
                        this.showMessage(`Sorting stopped: ${e.message ?? e}`);
                }
            } finally {
                if(this._running == running)
                    this._running = null;
                if(this._running == null)
                    this._hideProgress();
                this._notify();
            }
        })();
    }

    // Stop sorting.  start() continues where it was.
    interrupt()
    {
        this._abort.abort();
        this._abort = new AbortController();
        this._running = null;
        this._hideProgress();
    }

    // Return a page of sorted results.  If there aren't enough works for this page yet, wait for them.
    // The last page isn't empty until everything is sorted.
    async loadPage(page)
    {
        this.start();

        let { signal } = this._abort;
        let start = (page-1) * worksPerPage;
        while(this._works.length <= start && !this._sort.finished)
        {
            if(this._error != null)
                throw this._error;

            // If we were interrupted, make sure this is an AbortError, so the page is loaded again if it's
            // needed later.
            signal.throwIfAborted();
            if(this._running == null)
                this.start();

            await this._waitForChange(signal);
        }

        return { mediaIds: this._works.slice(start, start + worksPerPage).map(({ mediaId }) => mediaId) };
    }

    // Return the text to show on a thumbnail, or null if there isn't any.
    getThumbnailLabel(mediaId)
    {
        let work = this._worksByMediaId.get(mediaId);
        return work && getRankLabel(work, { rank: this._rank });
    }

    // Wait until results change, sorting stops, or signal is aborted.
    _waitForChange(signal)
    {
        return new Promise((resolve) => {
            let done = () => {
                this._listeners.delete(done);
                signal.removeEventListener("abort", done);
                resolve();
            };
            this._listeners.add(done);
            signal.addEventListener("abort", done, { once: true });
        });
    }

    _notify()
    {
        for(let listener of [...this._listeners])
            listener();
    }

    // PopularitySort has new results.
    _update(works)
    {
        this._works = works;
        this._worksByMediaId = new Map(works.map((work) => [work.mediaId, work]));

        if(this._sort.finished)
        {
            this._hideProgress();

            let { type, oldestDate } = this._finishedStatus ?? { };
            let count = works.length.toLocaleString();
            if(type == "coverage")
                this.showMessage(`Sorted ${count} works back to ${new Date(oldestDate).toLocaleDateString()}`);
            else if(type == "gave-up")
                this.showMessage(`Sorted ${count} works.  Stopped searching, since all of the recent results were hidden by filters.`);
            else
                this.showMessage(`Sorted all ${count} works`);
        }

        this._updateDataSource();
        this._notify();
    }

    // Replace the pages the data source has loaded with the new order.  Pages it hasn't loaded yet are added
    // by loadPage.
    _updateDataSource()
    {
        let dataSource = this._dataSource;
        let { idList } = dataSource;
        let lastPage = idList.getHighestLoadedPage();
        if(lastPage == 0)
            return;

        let mediaIds = this._works.map(({ mediaId }) => mediaId);

        // DataSource.addPage adds the work the user opened to the first page if it isn't in the results.  If it
        // still isn't, keep it, so the user can still move to other works from it.
        let initialMediaId = dataSource.getUrlMediaId(dataSource.args);
        if(initialMediaId != null)
            initialMediaId = helpers.mediaId.getMediaIdForPage(initialMediaId, 0);
        if(initialMediaId != null && !this._worksByMediaId.has(initialMediaId) && idList.getPageForMediaId(initialMediaId).page != null)
            mediaIds.unshift(initialMediaId);

        let previousMediaIds = idList.getAllMediaIds();
        let pages = new Map();
        for(let page = 1; page <= lastPage; ++page)
            pages.set(page, mediaIds.slice((page-1) * worksPerPage, page * worksPerPage));
        idList.replaceAll(pages);

        if(helpers.other.arrayEqual(previousMediaIds, idList.getAllMediaIds()))
            return;

        let e = new Event("results-changed");
        e.previousMediaIds = previousMediaIds;
        dataSource.dispatchEvent(e);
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

    _showStatus({ type, tier, counted, cooldownUntil, until, oldestDate })
    {
        if(type == "no-tiers")
            this.showMessage("No works are tagged as popular.  Sorting recent works instead.");
        else if(type == "coverage" || type == "gave-up")
        {
            // These are shown when sorting finishes.
            this._finishedStatus = { type, oldestDate };
        }
        else if(type == "paused")
        {
            // Keep showing this while we wait.
            let time = new Date(until).toLocaleTimeString();
            this._nextProgressAt = 0;
            this._showProgress(`Pixiv is limiting requests.  Bookmark counts are paused until ${time}.`);
        }
        else if(type == "searching")
        {
            this._searching = tier? `${tier.toLocaleString()}+ bookmarks`:"recent works";
            this._showProgress(`Searching ${this._searching}...`);
        }
        else if(type == "counting")
        {
            let label = `${counted.toLocaleString()} counted`;
            if(cooldownUntil != null)
                this._showProgress(`Waiting for Pixiv until ${new Date(cooldownUntil).toLocaleTimeString()}: ${label}`);
            else
                this._showProgress(`Sorting ${this._searching ?? "works"}: ${label}`);
        }
    }

    // Show a regular message.
    showMessage(message)
    {
        if(this._dataSource.active && ppixiv.app.getDisplayedScreen() == "search")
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
