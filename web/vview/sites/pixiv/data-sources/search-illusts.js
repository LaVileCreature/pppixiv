// /tags
//
// The new tag search UI is a bewildering mess:
// 
// - Searching for a tag goes to "/tags/TAG/artworks".  This searches all posts with the
// tag.  The API query is "/ajax/search/artworks/TAG".  The "top" tab is highlighted, but
// it's not actually on that tab and no tab button goes back here.  "Illustrations, Manga,
// Ugoira" in search options also goes here.
// 
// - The "Illustrations" tab goes to "/tags/TAG/illustrations".  The API is
// "/ajax/search/illustrations/TAG?type=illust_and_ugoira".  This is almost identical to
// "artworks", but excludes posts marked as manga.  "Illustrations, Ugoira"  in search
// options also goes here.
// 
// - Clicking "manga" goes to "/tags/TAG/manga".  The API is "/ajax/search/manga" and also
// sets type=manga.  This is "Manga" in the search options.  This page is also useless.
//
// The "manga only" and "exclude manga" pages are useless, since Pixiv doesn't make any
// useful distinction between "manga" and "illustrations with more than one page".  We
// only include them for completeness.
// 
// - You can search for just animations, but there's no button for it in the UI.  You
// have to pick it from the dropdown in search options.  This one is "illustrations?type=ugoira".
// Why did they keep using type just for one search mode?  Saying "type=manga" or any
// other type fails, so it really is just used for this.
// 
// - Clicking "Top" goes to "/tags/TAG" with no type.  This is a completely different
// page and API, "/ajax/search/top/TAG".  It doesn't actually seem to be a rankings
// page and just shows the same thing as the others with a different layout, so we
// ignore this and treat it like "artworks".
import DataSource from '/vview/sites/data-source.js';
import Widget from '/vview/widgets/widget.js';
import SavedSearchTags from '/vview/misc/saved-search-tags.js';
import { TagSearchBoxWidget } from '/vview/widgets/tag-search-dropdown.js';
import { DropdownMenuOpener } from '/vview/widgets/dropdown.js';
import KeyStorage from '/vview/misc/key-storage.js';
import BookmarkCounts from '/vview/misc/bookmark-counts.js';
import RequestCache from '/vview/misc/request-cache.js';
import PopularitySort, { getTierSearch, getTiersUnsupportedReason } from '/vview/sites/pixiv/data-sources/popularity-sort.js';
import { helpers } from '/vview/misc/helpers.js';

// This is shared by all searches, so they share the same cache and rate limiting.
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

        // If the user has viewed the image, we already know its bookmark count.
        getKnownCount: (illustId) => {
            let mediaId = helpers.mediaId.fromIllustId(illustId);
            return ppixiv.mediaCache.getMediaInfoSync(mediaId, { full: true })?.bookmarkCount;
        },
    });
    return _bookmarkCounts;
}

// Recent search pages that were loaded by our popularity sort.  Each combination of filters is a separate
// data source, but they mostly use the same search pages.
let _popularitySearchCache = new RequestCache({ isValid: (result) => !result.error });

export default class DataSource_Search extends DataSource
{
    get name() { return "search"; }
    get ui() { return UI; }

    constructor(args)
    {
        super(args);

        // Add the search tags to tag history.  We only do this at the start when the
        // data source is created, not every time we navigate back to the search.
        let tag = this._searchTags;
        if(tag)
            SavedSearchTags.add(tag);

        this.cacheSearchTitle();

        // Popularity sort state.  See _loadPopularityPage.
        this._popularitySort = null;
        this._popularityAbort = new AbortController();
        this._popularityBookmarkCounts = new Map();
        this._interruptedPages = new Set();
    }

    // The start page is Pixiv's page number.  Our popularity sort's pages don't match up with it.
    get supportsStartPage() { return this._popularityMode == null; }

    // If we're using our own popularity sort, return "hybrid" or "crawl".  See popularity-sort.js.
    //
    // This is in the hash, so it's not sent to Pixiv.
    get _popularityMode()
    {
        let mode = this.args.hash.get("popsort");
        return mode == "hybrid" || mode == "crawl"? mode:null;
    }

    // Return true if we should leave out works the user has already bookmarked.  This is only
    // supported by our popularity sort.
    get _hideBookmarked() { return this.args.hash.get("hide-bookmarked") == "1"; }

    get hasNoResults()
    {
        // Don't display "No Results" while we're still waiting for the user to enter a tag.
        if(!this._searchTags)
            return false;

        return super.hasNoResults;
    }

    get _searchTags()
    {
        return helpers.pixiv.getSearchTagsFromUrl(this.url);
    }

    startup()
    {
        super.startup();

        // Refresh our title when translations are toggled.
        ppixiv.settings.addEventListener("disable-translations", this.cacheSearchTitle);
    }

    shutdown()
    {
        super.shutdown();
        ppixiv.settings.removeEventListener("disable-translations", this.cacheSearchTitle);
        this.interruptLoading();
    }

    // Stop any popularity sort that's in progress.  If the page is needed later it'll be loaded again.
    interruptLoading()
    {
        this._popularityAbort.abort();
        this._popularityAbort = new AbortController();
    }

    clearCachedRequests()
    {
        _popularitySearchCache.clear();
    }

    // Each page of our popularity sort can take several seconds to load.
    get preloadDistance() { return this._popularityMode != null? 15:0; }

    loadPage(page, options)
    {
        let result = super.loadPage(page, options);

        // If the page was interrupted, forget about it once it finishes.  Otherwise, it would be treated
        // as the end of the results.
        if(this._popularityMode != null)
        {
            result.finally(() => {
                if(!this._interruptedPages.delete(page))
                    return;

                delete this.loadedPages[page];
                if(this.firstEmptyPage == page)
                    this.firstEmptyPage = -1;
            });
        }

        return result;
    }

    cacheSearchTitle = async() =>
    {
        this.title = "Search: ";
        let tags = this._searchTags;
        if(tags)
        {
            tags = await ppixiv.tagTranslations.translateTagList(tags, "en");
            let tagList = document.createElement("vv-container");
            for(let tag of tags)
            {
                // Force "or" lowercase.
                if(tag.toLowerCase() == "or")
                    tag = "or";
                
                let span = document.createElement("span");
                span.innerText = tag;
                span.classList.add("word");
                if(tag == "or")
                    span.classList.add("or");
                else if(tag == "(" || tag == ")")
                    span.classList.add("paren");
                else
                    span.classList.add("tag");
                
                tagList.appendChild(span);
            }

            this.title += tags.join(" ");
            this.displayingTags = tagList;
        }
        
        // Update our page title.
        this.callUpdateListeners();
    }

    async loadPageInternal(page)
    {
        // If we have no tags, we're probably on the "/tags" page, which is just a list of tags.  Don't
        // run a search with no tags.
        let tags = this._searchTags;
        if(!tags)
        {
            console.log("No search tags");
            return;
        }

        if(this._popularityMode != null)
            return await this._loadPopularityPage(page);

        let { url, args } = this._getSearchRequest({ tags, page });
        let result = await helpers.pixivRequest.get(url, args);
        let illusts = this._handleSearchResult(result);

        // Populate thumbnail data with this data.
        let mediaIds = await ppixiv.mediaCache.addMediaInfosPartial(illusts, "normal");
        return { mediaIds };
    }

    // Return the API URL and arguments to request a page of search results using the filters in our
    // URL.  apiArgs overrides API parameters.  If a parameter is null, it's removed.
    _getSearchRequest({ tags, page, apiArgs={} })
    {
        let args = { };
        this.url.searchParams.forEach((value, key) => { args[key] = value; });

        args.p = page;

        // "artworks" and "illustrations" are different on the search page: "artworks" uses "/tag/TAG/artworks",
        // and "illustrations" is "/tag/TAG/illustrations?type=illust_and_ugoira".
        let searchType = this.url.searchParams.get("type");
        let apiSearchType = null;

        if(searchType == "artwork")
        {
            // "artwork" doesn't use the type field.
            apiSearchType = "artworks";
        }
        else if(searchType == "illust_ugoira")
        {
            apiSearchType = "illustrations";
            args.type = "illust_and_ugoira";
        }
        else if(searchType == "manga")
        {
            apiSearchType = "manga";
            args.type = "manga";
        }
        else if(searchType == "ugoira")
        {
            apiSearchType = "illustrations";
            args.type = "ugoira";
        }
        else
            console.error("Invalid search type:", searchType);

        let searchMode = this.url.searchParams.get("s_mode");
        if(searchMode == "tag")
            args.s_mode = "s_tag";
        else if(searchMode == "tag_full")
            args.s_mode = "s_tag_full";
        else if(searchMode == "tc")
            args.s_mode = "s_tc";
        else if(searchMode == "tag_tc")
            args.s_mode = "s_tag_tc";
        else
        {
            console.error("Invalid search mode:", searchMode);
            args.s_mode = "s_tag";
        }

        for(let [key, value] of Object.entries(apiArgs))
        {
            if(value == null)
                delete args[key];
            else
                args[key] = value;
        }

        let url = "/ajax/search/" + apiSearchType + "/" + encodeURIComponent(tags);
        return { url, args };
    }

    // Store tag info from a search result, and return its list of works.
    _handleSearchResult(result, { storeRelatedTags=true }={})
    {
        let body = result.body;

        // Store related tags.  Only do this the first time and don't change it when we read
        // future pages, so the tags don't keep changing as you scroll around.
        if(storeRelatedTags && this.relatedTags == null)
        {
            this.relatedTags = body.relatedTags;
            this.callUpdateListeners();
        }

        // Add translations.
        let translations = [];
        for(let tag of Object.keys(body.tagTranslation))
        {
            translations.push({
                tag: tag,
                translation: body.tagTranslation[tag],
            });
        }
        ppixiv.tagTranslations.addTranslations(translations);

        // /ajax/search/illustrations returns results in body.illust.
        // /ajax/search/artworks returns results in body.illustManga.
        // /ajax/search/manga returns results in body.manga.
        let illusts = body.illust || body.illustManga || body.manga;
        return illusts.data;
    }

    // Load a page using our own popularity sort.  Each page is one sorted block.
    async _loadPopularityPage(page)
    {
        let { signal } = this._popularityAbort;

        if(this._popularitySort == null)
        {
            let unsupportedReason = getTiersUnsupportedReason({
                tags: this._searchTags,
                searchMode: this.url.searchParams.get("s_mode"),
            });

            this._popularitySort = new PopularitySort({
                mode: this._popularityMode,
                useTiers: unsupportedReason == null,
                config: {
                    // This is the same filter Pixiv uses for Premium users.
                    minBookmarks: parseInt(this.url.searchParams.get("blt")) || 0,
                },
                fetchPage: (args) => this._fetchPopularityPage(args),
                getCounts: (works, options) => getBookmarkCounts().getMany(works, options),
                countUncached: (works) => getBookmarkCounts().countUncached(works),
                onBlockGathered: (works) => this._preloadPopularityThumbnails(works),
                onStatus: (status) => this._showPopularityStatus(status),
            });

            if(this._popularityMode == "hybrid" && unsupportedReason == "title-search")
                this._showPopularityMessage("Popular works can't be found by title or caption.  Sorting recent works instead.");
        }

        try {
            let works = await this._popularitySort.nextBlock({ signal });
            if(works == null)
                return;

            for(let { mediaId, bookmarkCount } of works)
                this._popularityBookmarkCounts.set(mediaId, bookmarkCount);

            let pausedUntil = getBookmarkCounts().pausedUntil;
            if(pausedUntil != null)
            {
                let time = new Date(pausedUntil).toLocaleTimeString();
                this._showPopularityMessage(`Pixiv is limiting requests.  Bookmark counts are paused until ${time}.`);
            }

            return { mediaIds: works.map(({ mediaId }) => mediaId) };
        } catch(e) {
            if(signal.aborted)
            {
                console.log(`Loading page ${page} was interrupted`);
                this._interruptedPages.add(page);
                return;
            }

            // End the results here.
            console.error("Error loading popular works:", e);
            this._showPopularityMessage("Couldn't load popular works from Pixiv");
        } finally {
            this._hidePopularityProgress();
        }
    }

    // Load a search page for PopularitySort.
    async _fetchPopularityPage({ tier, page, signal, retry: retryingPage=false })
    {
        if(retryingPage)
            await helpers.other.sleep(2000, { signal });

        let tags = this._searchTags;
        if(tier != null)
            tags = getTierSearch(tags, tier);

        let { url, args } = this._getSearchRequest({
            tags, page,

            // Remove filters that only work with Premium.  We handle the bookmark count ourself.
            apiArgs: { q: tags, order: "date_d", blt: null, bgt: null },
        });

        // The order of arguments depends on which filters were changed first.
        let cacheKey = JSON.stringify([url, Object.entries(args).sort()]);

        let result = null, cached = false;
        for(let retry of [false, true])
        {
            ({ response: result, cached } = await _popularitySearchCache.get(cacheKey, ({ signal }) => {
                return helpers.pixivRequest.get(url, args, { signal });
            }, { signal, reload: retryingPage }));
            signal.throwIfAborted();

            if(!result.error)
                break;

            // Only retry once.  Several searches can be running at once, and these are associated with
            // the user's account.
            if(retry)
                throw new Error(`Search failed: ${result.message}`);

            await helpers.other.sleep(2000, { signal });
        }

        // Pixiv includes a few popular works with searches for free accounts.  It ignores search
        // filters, so we can only use these if there aren't any.
        let popular = [];
        if(tier == null && page == 1 && !this._hasSearchFilters)
            popular = [...result.body.popular?.permanent ?? [], ...result.body.popular?.recent ?? []];

        // Related tags for tier searches are for the users入り tag.
        let illusts = this._handleSearchResult(result, { storeRelatedTags: tier == null });
        let { lastPage } = result.body.illust || result.body.illustManga || result.body.manga;
        return {
            works: await this._registerPopularityWorks(illusts, { cached }),
            popularWorks: await this._registerPopularityWorks(popular, { cached }),
            lastPage,
        };
    }

    // Return true if the search has any filters other than the tags.
    get _hasSearchFilters()
    {
        let params = this.url.searchParams;
        if(params.get("type") != "artwork")
            return true;

        for(let key of params.keys())
        {
            if(["q", "type", "s_mode", "order", "p", "blt", "bgt"].indexOf(key) == -1)
                return true;
        }
        return false;
    }

    // Register works from a search page.  If cached is true, this is an older response.
    async _registerPopularityWorks(illusts, { cached })
    {
        illusts = illusts.filter((illust) => !illust.isAdContainer);

        // The user may have changed bookmarks since we got this response.  Use what we know now, so we
        // don't overwrite it with old data.
        if(cached)
        {
            for(let illust of illusts)
            {
                let mediaInfo = ppixiv.mediaCache.getMediaInfoSync(helpers.mediaId.fromIllustId(illust.id), { full: false });
                if(mediaInfo != null)
                    illust.bookmarkData = mediaInfo.bookmarkData? { ...mediaInfo.bookmarkData }:null;
            }
        }

        let works = illusts.map(({ id, createDate, tags, userId, bookmarkData }) => ({
            illustId: id,
            mediaId: helpers.mediaId.fromIllustId(id),
            createDate,

            // Leave out muted works, so we don't look up bookmark counts for them.
            hidden: ppixiv.muting.anyTagMuted(tags) != null || ppixiv.muting.isUserIdMuted(userId) ||
                (this._hideBookmarked && bookmarkData != null),
        }));

        await ppixiv.mediaCache.addMediaInfosPartial(illusts, "normal");
        return works;
    }

    // Start loading thumbnails for a block while we're looking up its bookmark counts, so they're ready
    // when it's displayed.
    _preloadPopularityThumbnails(works)
    {
        // If the user is viewing an image, don't slow it down.
        if(!this.active || ppixiv.app.getDisplayedScreen() != "search")
            return;

        let { signal } = this._popularityAbort;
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

    _showPopularityStatus({ type, tier, tiers, done, total, cooldownUntil, oldestDate })
    {
        if(type == "no-tiers")
            this._showPopularityMessage("No works are tagged as popular.  Sorting recent works instead.");
        else if(type == "coverage")
            this._showPopularityMessage(`Sorted works back to ${new Date(oldestDate).toLocaleDateString()}`);
        else if(type == "gave-up")
            this._showPopularityMessage("Stopped searching, since all of the recent results were hidden by filters");
        else if(type == "searching")
            this._showPopularityProgress(tier? `Searching ${tier}+ bookmarks...`:"Searching recent works...");
        else if(type == "counting" && cooldownUntil != null)
        {
            let time = new Date(cooldownUntil).toLocaleTimeString();
            this._showPopularityProgress(`Waiting for Pixiv until ${time}: ${done} / ${total}`);
        }
        else if(type == "counting" && done < total)
        {
            let label = tiers[0] == null? "recent works":`${tiers[tiers.length-1]}+ bookmarks`;
            this._showPopularityProgress(`Sorting ${label}: ${done} / ${total}`);
        }
    }

    // Show a regular message.
    _showPopularityMessage(message)
    {
        if(this.active)
            ppixiv.message.show(message);
    }

    // Show the popularity sort's progress.  This stays until _hidePopularityProgress is called.
    _showPopularityProgress(message)
    {
        // Don't show this on top of images, or replace other messages.
        if(!this.active || ppixiv.app.getDisplayedScreen() != "search")
            return;
        if(ppixiv.message.currentMessage != null && ppixiv.message.currentMessage != this._popularityProgress)
            return;

        // This is called for each request, so don't update too often.
        let now = Date.now();
        if(ppixiv.message.currentMessage != null && now < this._nextPopularityProgressAt)
            return;

        this._nextPopularityProgressAt = now + 500;
        this._popularityProgress = message;
        ppixiv.message.show(message, { timeout: null });
    }

    _hidePopularityProgress()
    {
        if(this._popularityProgress != null && ppixiv.message.currentMessage == this._popularityProgress)
            ppixiv.message.hide();
        this._popularityProgress = null;
    }

    // Show bookmark counts on thumbnails when we're sorting by them.
    getThumbnailLabel(mediaId)
    {
        return this._popularityBookmarkCounts.get(mediaId)?.toLocaleString();
    }

    get pageTitle()
    {
        return this.title;
    }

    getDisplayingText()
    {
        return this.displayingTags ?? "Search works";
    };

    // Return URL with the search mode set to mode.
    setUrlSearchMode(url, mode)
    {
        url = new URL(url);
        url = helpers.pixiv.getUrlWithoutLanguage(url);

        // Only "ugoira" searches use type in the query.  It causes an error in other modes, so remove it.
        if(mode == "illust")
            url.searchParams.set("type", "illust");
        else if(mode == "ugoira")
            url.searchParams.set("type", "ugoira");
        else
            url.searchParams.delete("type");

        let searchType = "artwork";
        if(mode == "manga")
            searchType = "manga";
        else if(mode == "ugoira" || mode == "illust")
            searchType = "illustrations";

        // Set the type in the URL.
        let parts = url.pathname.split("/");
        parts[3] = searchType;
        url.pathname = parts.join("/");
        return url;
    }
}

class UI extends Widget
{
    constructor({ dataSource, ...options })
    {
        super({ ...options, template: `
            <div>
                <div class=tag-search-with-related-tags>
                    <vv-container class=tag-search-box-container></vv-container>
                </div>

                <div class=box-button-row>
                    ${ helpers.createBoxLink({label: "Ages",    classes: ["ages-button"] }) }
                    ${ helpers.createBoxLink({label: "Sort",    classes: ["sort-button"] }) }
                    ${ helpers.createBoxLink({label: "Type",    classes: [["search-type-button"]] }) }
                    ${ helpers.createBoxLink({label: "Search mode",    classes: ["search-mode-button"] }) }
                    ${ helpers.createBoxLink({label: "Image size",    classes: ["image-size-button"] }) }
                    ${ helpers.createBoxLink({label: "Aspect",    classes: ["aspect-ratio-button"] }) }
                    ${ helpers.createBoxLink({label: "# Bookmarks",    classes: ["bookmark-count-button", "premium-only"] }) }
                    ${ helpers.createBoxLink({label: "Bookmarked",    classes: ["bookmarked-by-user", "premium-only"] }) }
                    ${ helpers.createBoxLink({label: "Time",    classes: ["time-ago-button"] }) }
                    ${ helpers.createBoxLink({label: "Hide AI",    popup: "Show or hide AI works",   dataType: "hide-ai" }) }
                    ${ helpers.createBoxLink({label: "Hide bookmarked", popup: "Show or hide works you've bookmarked", dataType: "hide-bookmarked" }) }
                    ${ helpers.createBoxLink({label: "Reset", popup: "Clear all search options", classes: ["reset-search"] }) }
                </div>
            </div>
        `});

        this.dataSource = dataSource;
        this.dataSource.addEventListener("updated", () => this.refresh(), this._signal);

        dataSource.setupDropdown(this.querySelector(".ages-button"), [{
            createOptions: { label: "All",  dataset: { default: true } },
            setupOptions: { fields: {mode: null} },
        }, {
            createOptions: { label: "All ages" },
            setupOptions: { fields: {mode: "safe"} },
        }, {
            createOptions: { label: "R18", classes: ["r18"] },
            setupOptions: { fields: {mode: "r18"} },
        }]);

        // The bookmark count filter normally needs premium, but our popularity sort supports it for
        // everyone.  If the user doesn't have premium, remove it when returning to a regular sort, since
        // it won't do anything and the button to remove it will be hidden.
        let usingPopularitySort = dataSource._popularityMode != null;
        if(usingPopularitySort)
            this.querySelector(".bookmark-count-button").classList.remove("premium-only");
        let clearPopularitySort = {"#popsort": null};
        if(!ppixiv.pixivInfo.premium)
            clearPopularitySort = { ...clearPopularitySort, blt: null, bgt: null };

        dataSource.setupDropdown(this.querySelector(".sort-button"), [{
            createOptions: { label: "Newest",              dataset: { default: true } },
            setupOptions: { fields: {order: null, ...clearPopularitySort}, defaults: {order: "date_d"} }
        }, {
            createOptions: { label: "Oldest" },
            setupOptions: { fields: {order: "date", ...clearPopularitySort} }
        }, {
            createOptions: { label: "Popularity",          classes: ["premium-only"] },
            setupOptions: { fields: {order: "popular_d", "#popsort": null} }
        }, {
            createOptions: { label: "Popular with men",    classes: ["premium-only"] },
            setupOptions: { fields: {order: "popular_male_d", "#popsort": null} }
        }, {
            createOptions: { label: "Popular with women",  classes: ["premium-only"] },
            setupOptions:  { fields: {order: "popular_female_d", "#popsort": null} }
        }, {
            // These are our own sorts, which don't need premium.  See popularity-sort.js.
            createOptions: {
                label: "Popular (free)",
                popup: "Search users入り tags from most to least popular, and sort each group by bookmarks",
                dataset: { shortLabel: "Popular" },
            },
            setupOptions: { fields: {order: null, "#popsort": "hybrid"} }
        }, {
            createOptions: {
                label: "Popular (recent crawl)",
                popup: "Sort the most recent works by bookmarks",
                dataset: { shortLabel: "Popular recent" },
            },
            setupOptions: { fields: {order: null, "#popsort": "crawl"} }
        }]);

        dataSource.setupDropdown(this.querySelector(".search-type-button"), [{
            createOptions: { label: "All",             dataset: { default: true } },
            setupOptions: { fields: {type: "artwork"} }
        }, {
            createOptions: { label: "Illustrations" },
            setupOptions: { fields: {type: "illust_ugoira"} }
        }, {
            createOptions: { label: "Manga" },
            setupOptions: { fields: {type: "manga"} }
        }, {
            createOptions: { label: "Animations" },
            setupOptions: { fields: {type: "ugoira"} }
        }]);

        dataSource.setItem(this.root, {
            type: "hide-ai",
            toggle: true,
            fields: {ai_type: "1"},
        });

        dataSource.setItem(this.root, {
            type: "hide-bookmarked",
            toggle: true,
            fields: {"#hide-bookmarked": "1"},
        });
        this.root.querySelector(`[data-type='hide-bookmarked']`).hidden = !usingPopularitySort;

        // Hide "Hide AI" if the user's global setting hides it.  This API doesn't really
        // make sense, it would be a lot cleaner if the global setting just set the default.
        if(ppixiv.pixivInfo.hideAiWorks)
            this.root.querySelector(`[data-type='hide-ai']`).hidden = true;

        // The fields in the URL ("tc") and the fields in the API ("s_tc") don't match
        // up (they used to).  We'll adjust the API parameters in loadPageInternal.
        dataSource.setupDropdown(this.querySelector(".search-mode-button"), [{
            createOptions: { label: "Tag",               dataset: { default: true } },
            setupOptions: { fields: {s_mode: "tag"} },
        }, {
            // On Pixiv's page, this mode goes to a legacy path-based URL scheme.  We
            // don't do that.  This will cause this particular search mode to not match
            // up with the underlying page's URLs, but this one's too obscure and annoying
            // to bother with.
            createOptions: { label: "Exact tag match" },
            setupOptions:  { fields: {s_mode: "tag_full"} },
        }, {
            createOptions: { label: "Title, Caption" },
            setupOptions:  { fields: {s_mode: "tc"} },
        }, {
            createOptions: { label: "Tags, Title, Caption" },
            setupOptions:  { fields: {s_mode: "tag_tc"} },
        }]);

        dataSource.setupDropdown(this.querySelector(".image-size-button"), [{
            createOptions: { label: "All",               dataset: { default: true } },
            setupOptions: { fields: {wlt: null, hlt: null, wgt: null, hgt: null} },
        }, {
            createOptions: { label: "High-res" },
            setupOptions: { fields: {wlt: 3000, hlt: 3000, wgt: null, hgt: null} },
        }, {
            createOptions: { label: "Medium-res" },
            setupOptions: { fields: {wlt: 1000, hlt: 1000, wgt: 2999, hgt: 2999} },
        }, {
            createOptions: { label: "Low-res" },
            setupOptions: { fields: {wlt: null, hlt: null, wgt: 999, hgt: 999} },
        }]);

        dataSource.setupDropdown(this.querySelector(".aspect-ratio-button"), [{
            createOptions: {label: "All",               icon: "", dataset: { default: true } },
            setupOptions: { fields: {ratio: null} },
        }, {
            createOptions: {label: "Landscape",         icon: "panorama" },
            setupOptions: { fields: {ratio: "0.5"} },
        }, {
            createOptions: {label: "Portrait",          icon: "portrait" },
            setupOptions: { fields: {ratio: "-0.5"} },
        }, {
            createOptions: {label: "Square",            icon: "crop_square" },
            setupOptions: { fields: {ratio: "0"} },
        }]);

        // The Pixiv search form shows 300-499, 500-999 and 1000-.  That's not
        // really useful and the query parameters let us filter differently, so we
        // replace it with a more useful "minimum bookmarks" filter.
        dataSource.setupDropdown(this.querySelector(".bookmark-count-button"), [{
            createOptions: { label: "All",               dataType: "bookmarks-all",    dataset: { default: true } },
            setupOptions: { fields: {blt: null, bgt: null} },
        }, {
            createOptions: { label: "100+",              dataType: "bookmarks-100" },
            setupOptions: { fields: {blt: 100, bgt: null} },
        }, {
            createOptions: { label: "250+",              dataType: "bookmarks-250" },
            setupOptions: { fields: {blt: 250, bgt: null} },
        }, {
            createOptions: { label: "500+",              dataType: "bookmarks-500" },
            setupOptions: { fields: {blt: 500, bgt: null} },
        }, {
            createOptions: { label: "1000+",             dataType: "bookmarks-1000" },
            setupOptions: { fields: {blt: 1000, bgt: null} },
        }, {
            createOptions: { label: "2500+",             dataType: "bookmarks-2500" },
            setupOptions: { fields: {blt: 2500, bgt: null} },
        }, {
            createOptions: { label: "5000+",             dataType: "bookmarks-5000" },
            setupOptions: { fields: {blt: 5000, bgt: null} },
        }]);
        
        dataSource.setupDropdown(this.querySelector(".bookmarked-by-user"), [{
            createOptions: { label: "All",               dataType: "bookmarks-all",    dataset: { default: true } },
            setupOptions: { fields: {wib: null} },
        }, {
            createOptions: { label: "All bookmarks",     dataType: "bookmarks-all-user" },
            setupOptions: { fields: {wib: 1} },
        }, {
            createOptions: { label: "Public bookmarks",  dataType: "bookmarks-public" },
            setupOptions: { fields: {wib: 2} },
        }, {
            createOptions: { label: "Private bookmarks", dataType: "bookmarks-private" },
            setupOptions: { fields: {wib: 3} },
        }]);

        // The time-ago dropdown has a custom layout, so create it manually.
        new DropdownMenuOpener({
            button: this.querySelector(".time-ago-button"),
            createDropdown: ({...options}) => {
                let dropdown = new Widget({
                    ...options,
                    template: `
                        <div class=vertical-list>
                            ${ helpers.createBoxLink({label: "All",               dataType: "time-all",  dataset: { default: true } }) }
                            ${ helpers.createBoxLink({label: "This week",         dataType: "time-week", dataset: { shortLabel: "Weekly" } }) }
                            ${ helpers.createBoxLink({label: "This month",        dataType: "time-month" }) }
                            ${ helpers.createBoxLink({label: "This year",         dataType: "time-year" }) }

                            <div class=years-ago>
                                ${ helpers.createBoxLink({label: "1",             dataType: "time-years-ago-1", dataset: { shortLabel: "1 year" } }) }
                                ${ helpers.createBoxLink({label: "2",             dataType: "time-years-ago-2", dataset: { shortLabel: "2 years" } }) }
                                ${ helpers.createBoxLink({label: "3",             dataType: "time-years-ago-3", dataset: { shortLabel: "3 years" } }) }
                                ${ helpers.createBoxLink({label: "4",             dataType: "time-years-ago-4", dataset: { shortLabel: "4 years" } }) }
                                ${ helpers.createBoxLink({label: "5",             dataType: "time-years-ago-5", dataset: { shortLabel: "5 years" } }) }
                                ${ helpers.createBoxLink({label: "6",             dataType: "time-years-ago-6", dataset: { shortLabel: "6 years" } }) }
                                ${ helpers.createBoxLink({label: "7",             dataType: "time-years-ago-7", dataset: { shortLabel: "7 years" } }) }
                                <span>years ago</span>
                            </div>
                        </div>
                    `,
                });

                // The time filter is a range, but I'm not sure what time zone it filters in
                // (presumably either JST or UTC).  There's also only a date and not a time,
                // which means you can't actually filter "today", since there's no way to specify
                // which "today" you mean.  So, we offer filtering starting at "this week",
                // and you can just use the default date sort if you want to see new posts.
                // For "this week", we set the end date a day in the future to make sure we
                // don't filter out posts today.
                dataSource.setItem(dropdown, { type: "time-all", fields: {scd: null, ecd: null} });

                let formatDate = (date) =>
                {
                    return (date.getYear() + 1900).toFixed().padStart(2, "0") + "-" +
                            (date.getMonth() + 1).toFixed().padStart(2, "0") + "-" +
                            date.getDate().toFixed().padStart(2, "0");
                };

                let setDateFilter = (name, start, end) =>
                {
                    let startDate = formatDate(start);
                    let endDate = formatDate(end);
                    dataSource.setItem(dropdown, { type: name, fields: {scd: startDate, ecd: endDate} });
                };

                let tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
                let lastWeek = new Date(); lastWeek.setDate(lastWeek.getDate() - 7);
                let lastMonth = new Date(); lastMonth.setMonth(lastMonth.getMonth() - 1);
                let lastYear = new Date(); lastYear.setFullYear(lastYear.getFullYear() - 1);
                setDateFilter("time-week", lastWeek, tomorrow);
                setDateFilter("time-month", lastMonth, tomorrow);
                setDateFilter("time-year", lastYear, tomorrow);
                for(let yearsAgo = 1; yearsAgo <= 7; ++yearsAgo)
                {
                    let startYear = new Date(); startYear.setFullYear(startYear.getFullYear() - yearsAgo - 1);
                    let endYear = new Date(); endYear.setFullYear(endYear.getFullYear() - yearsAgo);
                    setDateFilter("time-years-ago-" + yearsAgo, startYear, endYear);
                }

                // The "reset search" button removes everything in the query except search terms, and resets
                // the search type.
                let box = this.querySelector(".reset-search");
                let url = new URL(this.dataSource.url);
                let tag = helpers.pixiv.getSearchTagsFromUrl(url);
                url.searchParams.set("s_mode", "tag");
                url.searchParams.set("type", "artwork");
                if(tag != null)
                    url.searchParams.set("q", tag);

                let args = new helpers.args(url);
                args.hash.delete("popsort");
                args.hash.delete("hide-bookmarked");
                if(!ppixiv.pixivInfo.premium)
                {
                    args.query.delete("blt");
                    args.query.delete("bgt");
                }
                box.href = args.url;

                return dropdown;
            },
        });

        // Create the tag dropdown for the search page input.
        this.tagSearchBox = new TagSearchBoxWidget({
            container: this.querySelector(".tag-search-box-container"),
            dataSource: this.dataSource,
        });

        // Fill the search box with the current tag.
        //
        // Add a space to the end, so another tag can be typed immediately after focusing an existing search.
        let search = this.dataSource._searchTags;
        if(search)
            search += " ";
        this.querySelector(".tag-search-box .input-field-container > input").value = search;
    }
}
