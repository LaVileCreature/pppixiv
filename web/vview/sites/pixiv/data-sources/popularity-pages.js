// This connects PopularitySort to a data source.  It sorts in the background, shows progress, and updates
// the data source's results as works are counted.
import KeyStorage from '/vview/misc/key-storage.js';
import BookmarkCounts from '/vview/misc/bookmark-counts.js';
import PopularitySort, { getRankLabel, rankModes } from '/vview/sites/pixiv/data-sources/popularity-sort.js';
import { backgroundSleep } from '/vview/misc/background-sleep.js';
import { helpers } from '/vview/misc/helpers.js';

// True if the page is probably being closed or reloaded.
let _leavingPage = false;
function watchForLeavingPage()
{
    window.addEventListener("beforeunload", () => {
        _leavingPage = true;

        // If we're still here after this, the user cancelled it or it was a download.
        realSetTimeout(() => _leavingPage = false, 5000);
    });
}

// Requests are cancelled when the page is closed, which looks the same as a connection error.  Rate limiting
// is shared with other tabs and remembered after reloading, so don't return these errors to BookmarkCounts.
async function ignoreErrorsWhenLeaving(promise)
{
    try {
        return await promise;
    } catch(e) {
        if(_leavingPage)
            await helpers.other.sleep(5000);
        throw e;
    }
}

// Make a request for BookmarkCounts.
async function fetchBookmarkCount(...args)
{
    let response = await ignoreErrorsWhenLeaving((window.realFetch ?? window.fetch)(...args));
    let { status, ok, headers } = response;
    return { status, ok, headers, json: () => ignoreErrorsWhenLeaving(response.json()) };
}

// This is shared by everything, so it all uses the same cache and rate limiting.
let _bookmarkCounts = null;
export function getBookmarkCounts()
{
    if(_bookmarkCounts != null)
        return _bookmarkCounts;

    watchForLeavingPage();

    const rateKey = "ppixiv-bookmark-count-rate";
    _bookmarkCounts = new BookmarkCounts({
        fetch: fetchBookmarkCount,
        sleep: backgroundSleep,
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
        // registered for the results.  Returns { mediaIds, popularMediaIds, lastPage, isEmpty }.
        fetchPage,

        // Get works from popularity indexes: getIndexedWorks({ signal }).  This is the same as PopularitySort's
        // getKnownWorks, but works are in the format in popularity-index.js.
        getIndexedWorks=null,

        // What to call works that aren't from a tier in progress messages.
        searchLabel="recent works",

        // Other options for PopularitySort.
        ...sortOptions
    })
    {
        this._dataSource = dataSource;
        this._searchLabel = searchLabel;
        this._abort = new AbortController();
        this._rank = getRank(dataSource);

        // The sorted results so far, and the same works by media ID.
        this._works = [];
        this._worksByMediaId = new Map();

        // Media IDs from indexes that turned out to be deleted or hidden once we loaded their media info.
        this._removedMediaIds = new Set();

        // True while _updateDataSource is loading media info, and if it needs to run again after that.
        this._updatingDataSource = false;
        this._updateDataSourceAgain = false;

        // The sort that's running in the background, as { signal }, or null if it isn't running.
        this._running = null;

        // True if any works were left out because they're hidden.
        this._hidWorks = false;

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
                let { mediaIds, popularMediaIds=[], ...result } = await fetchPage(args);
                return {
                    works: this._getWorks(mediaIds),
                    popularWorks: this._getWorks(popularMediaIds),
                    ...result,
                };
            },
            getCounts: (works, options) => bookmarkCounts.getMany(works, { ...options, needViews }),
            getViewCount: (illustId) => bookmarkCounts.getViewCount(illustId),
            getKnownWorks: async(options) => {
                let { works=[], sources=new Map() } = await getIndexedWorks?.(options) ?? { };
                return { works: this._getKnownWorks(works), sources };
            },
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

    // Return true if we found works, but they were all left out because they're hidden.
    get hidAllWorks()
    {
        if(!this._hidWorks || !this._sort.finished || this._works.length > 0)
            return false;

        // If there are works that aren't hidden, they don't have enough bookmarks.
        return !this._sort.foundAnyWorks || this._sort.works.length > 0;
    }

    // Return a page of sorted results.  If there aren't enough works for this page yet, wait for them.
    // The last page isn't empty until everything is sorted.
    async loadPage(page)
    {
        this.start();

        let { signal } = this._abort;
        let start = (page-1) * worksPerPage;
        while(true)
        {
            // Works from indexes don't have media info yet.  This can remove some of them, and the order can
            // change while we wait, so check what we have after it.
            await this._loadMediaInfo(page * worksPerPage);
            if(this._getMissingMediaInfo(page * worksPerPage).length > 0)
                continue;
            if(this._works.length > start || this._sort.finished)
                break;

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

    // Return what to show on a thumbnail, or null.  See DataSource.getThumbnailLabel.
    getThumbnailLabel(mediaId)
    {
        let work = this._worksByMediaId.get(mediaId);
        let text = work && getRankLabel(work, { rank: this._rank });
        return text? { text, icon: "favorite" }:null;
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
        this._setWorks(works);

        if(this._sort.finished)
        {
            this._hideProgress();

            let { type, oldestDate } = this._finishedStatus ?? { };
            let count = this._works.length.toLocaleString();
            if(type == "coverage")
                this.showMessage(`Sorted ${count} works back to ${new Date(oldestDate).toLocaleDateString()}`);
            else if(type == "gave-up")
                this.showMessage(`Sorted ${count} works.  Stopped searching, since all of the recent results were hidden by filters.`);
            else if(this._works.length > 0)
                this.showMessage(`Sorted all ${count} works`);
        }

        this._updateDataSource();
        this._notify();
    }

    _setWorks(works)
    {
        if(this._removedMediaIds.size > 0)
            works = works.filter(({ mediaId }) => !this._removedMediaIds.has(mediaId));

        this._works = works;
        this._worksByMediaId = new Map(works.map((work) => [work.mediaId, work]));
    }

    // Return the media IDs of the first count works that we don't have media info for.
    _getMissingMediaInfo(count)
    {
        return this._works.slice(0, count).map(({ mediaId }) => mediaId).filter((mediaId) => {
            return ppixiv.mediaCache.getMediaInfoSync(mediaId, { full: false }) == null;
        });
    }

    // Load media info for the first count works.  Works that don't exist anymore or shouldn't be shown are
    // removed, which moves others up, so repeat this until we have all of them.
    async _loadMediaInfo(count)
    {
        let mediaIds;
        while((mediaIds = this._getMissingMediaInfo(count)).length > 0)
        {
            // This works for any artist's works, and includes the user's bookmarks.
            let { userId } = ppixiv.pixivInfo;
            for(let start = 0; start < mediaIds.length; start += worksPerPage)
            {
                // Use force to try works that failed to load a moment ago again.  Otherwise, we'd think they don't
                // exist anymore.
                await ppixiv.mediaCache.batchGetMediaInfoPartial(mediaIds.slice(start, start + worksPerPage), { userId, force: true });
            }

            // The index doesn't know if the user bookmarked a work since it was created.
            let loaded = this._getWorks(mediaIds);

            // If this didn't return anything at all, something is probably wrong with Pixiv.  Stop, so we don't
            // go through the whole index.
            if(loaded.length == 0 && mediaIds.length >= 20)
                throw new Error("Couldn't load works from the popularity index");

            let shown = new Set(loaded.filter(({ hidden }) => !hidden).map(({ mediaId }) => mediaId));
            for(let mediaId of mediaIds)
            {
                if(!shown.has(mediaId))
                    this._removedMediaIds.add(mediaId);
            }
            this._setWorks(this._works);
        }
    }

    // Replace the pages the data source has loaded with the new order.  If we don't have media info for all of
    // them, load it first.
    async _updateDataSource()
    {
        if(this._updatingDataSource)
        {
            this._updateDataSourceAgain = true;
            return;
        }

        this._updatingDataSource = true;
        try {
            do
            {
                this._updateDataSourceAgain = false;

                // Do this without waiting if we can.
                let count = this._dataSource.idList.getHighestLoadedPage() * worksPerPage;
                if(this._getMissingMediaInfo(count).length > 0)
                    await this._loadMediaInfo(count);
                this._replaceDataSourcePages();
            } while(this._updateDataSourceAgain);
        } catch(e) {
            // Leave the current results alone.  This is tried again on the next update.
            console.error("Couldn't load works from the popularity index:", e);
        } finally {
            this._updatingDataSource = false;
        }
    }

    // Replace the pages the data source has loaded.  Pages it hasn't loaded yet are added by loadPage.
    _replaceDataSourcePages()
    {
        let dataSource = this._dataSource;
        let { idList } = dataSource;
        let lastPage = idList.getHighestLoadedPage();
        if(lastPage == 0)
            return;

        // Pages can be loaded while we're loading media info.  They're already in the current order.
        let count = lastPage * worksPerPage;
        if(this._getMissingMediaInfo(count).length > 0)
        {
            this._updateDataSourceAgain = true;
            return;
        }

        let mediaIds = this._works.slice(0, count).map(({ mediaId }) => mediaId);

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
        let isMuted = ppixiv.muting.getMutedFilter({ viewingUserId });
        let { hidesBookmarked } = this._dataSource;
        let works = [];
        for(let mediaId of mediaIds)
        {
            let mediaInfo = ppixiv.mediaCache.getMediaInfoSync(mediaId, { full: false });
            if(mediaInfo == null)
                continue;

            // Leave out muted works, so we don't look up bookmark counts for them.  If we're viewing an
            // artist, only do this for muted tags.
            let { illustId, createDate, bookmarkData } = mediaInfo;
            let hidden = isMuted(mediaInfo) || isHiddenBySettings?.(mediaInfo) || (hidesBookmarked && bookmarkData != null);
            if(hidden)
                this._hidWorks = true;
            works.push({ illustId, mediaId, createDate, hidden });
        }
        return works;
    }

    // Get works for PopularitySort's getKnownWorks from works in an index.  Hidden works are left out.
    _getKnownWorks(indexedWorks)
    {
        let bookmarkCounts = getBookmarkCounts();
        let isMuted = ppixiv.muting.getMutedFilter();
        let isHiddenBySettings = ppixiv.muting.getHiddenFilter();
        let { hidesBookmarked } = this._dataSource;
        let works = [];
        for(let work of indexedWorks)
        {
            let { illustId, createDate, tags, userId, aiType, bookmarked, tier, bookmarkCount, viewCount } = work;
            let mediaId = helpers.mediaId.fromIllustId(illustId);

            // If we've already loaded this work, what we know about it is newer.
            let mediaInfo = ppixiv.mediaCache.getMediaInfoSync(mediaId, { full: false }) ??
                { illustId, createDate, tagList: tags, userId, aiType, bookmarkData: bookmarked? { }:null };
            if(isMuted(mediaInfo) || isHiddenBySettings?.(mediaInfo) || (hidesBookmarked && mediaInfo.bookmarkData != null))
            {
                this._hidWorks = true;
                continue;
            }

            works.push({
                illustId, mediaId, createDate, tier, bookmarkCount, viewCount,
                expired: bookmarkCount == null || bookmarkCounts.isExpired(work, work),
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
            this._searching = tier? `${tier.toLocaleString()}+ bookmarks`:this._searchLabel;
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
