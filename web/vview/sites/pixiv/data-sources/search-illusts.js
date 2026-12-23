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
import { MinBookmarksInput, DateRangeInput } from '/vview/widgets/custom-filters.js';
import { getSearchRequest, getSearchResults, getSearchUrlWithoutFilters, searchHasFilters } from '/vview/sites/pixiv/search-request.js';
import { hasExcludedTags } from '/vview/misc/search-tags.js';
import { getSearchKey } from '/vview/misc/new-works.js';
import RequestCache from '/vview/misc/request-cache.js';
import PopularityPages, { setupRankDropdown } from '/vview/sites/pixiv/data-sources/popularity-pages.js';
import { getTierSearch, getTiersUnsupportedReason, hasExactTags } from '/vview/sites/pixiv/data-sources/popularity-sort.js';
import PopularityIndexDialog from '/vview/widgets/popularity-index-dialog.js';
import { helpers } from '/vview/misc/helpers.js';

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

        // This is created when it's first used.  See _createPopularityPages.
        this._popularityPages = null;
    }

    // The start page is Pixiv's page number.  Our popularity sort's pages don't match up with it.
    get supportsStartPage() { return this._popularityMode == null; }

    // If we're using our own popularity sort, return "hybrid" or "crawl".  See popularity-sort.js.
    //
    // This is in the hash, so it's not sent to Pixiv.
    get _popularityMode()
    {
        // Pixiv can't list recent works without any tags.
        let mode = this.args.hash.get("popsort");
        return mode == "hybrid" || (mode == "crawl" && this._searchTags)? mode:null;
    }

    // Return true if we should leave out works the user has already bookmarked.  This is only
    // supported by our popularity sort.
    get _hideBookmarked() { return this.args.hash.get("hide-bookmarked") == "1"; }

    get hasNoResults()
    {
        // Don't display "No Results" while we're still waiting for the user to enter a tag.
        if(!this._searchTags && this._popularityMode == null)
            return false;

        return super.hasNoResults;
    }

    get urlWithoutFilters()
    {
        if(!searchHasFilters(this.url) && !this._hideBookmarked)
            return null;
        return getSearchUrlWithoutFilters(this.url, { sort: ppixiv.settings.get("new_search_sort") });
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

        // If we were sorting by popularity, continue where we stopped.
        this._popularityPages?.start();
    }

    shutdown()
    {
        super.shutdown();
        ppixiv.settings.removeEventListener("disable-translations", this.cacheSearchTitle);
        this.interruptLoading();
    }

    // Stop any popularity sort that's in progress.  It continues when the search is shown again.
    interruptLoading()
    {
        this._popularityPages?.interrupt();
    }

    clearCachedRequests()
    {
        _popularitySearchCache.clear();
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
        else if(this._popularityMode != null)
            this.title = "Popular works";
        
        // Update our page title.
        this.callUpdateListeners();
    }

    async loadPageInternal(page)
    {
        // This also works without any tags, since it searches for users入り tags.
        if(this._popularityMode != null)
        {
            this._popularityPages ??= this._createPopularityPages();
            return await this._popularityPages.loadPage(page);
        }

        // If we have no tags, we're probably on the "/tags" page, which is just a list of tags.  Don't
        // run a search with no tags.
        let tags = this._searchTags;
        if(!tags)
        {
            console.log("No search tags");
            return;
        }

        let { url, args, excludedTags } = this._getSearchRequest({ tags, page });
        let result = await helpers.pixivRequest.getOrThrow(url, args);
        let { data: illusts, lastPage } = this._handleSearchResult(result, { excludedTags });

        // Mark works that were posted since the last time the user looked at this search.  This only makes
        // sense if they're sorted by date.
        if((this.url.searchParams.get("order") ?? "date_d") == "date_d")
        {
            let filtered = searchHasFilters(this.url);
            await this.updateNewWorks(getSearchKey(tags), illusts.map(({ id }) => id), { page, filtered });
        }

        // Populate thumbnail data with this data.
        let mediaIds = await ppixiv.mediaCache.addMediaInfosPartial(illusts, "normal");
        return { mediaIds, allowEmpty: excludedTags.length > 0 && page < lastPage };
    }

    // Return the API URL and arguments to request a page of this search.  See getSearchRequest.
    _getSearchRequest(args)
    {
        return getSearchRequest(this.url, args);
    }

    // Store tag info from a search result, and return its works.  See getSearchResults.
    _handleSearchResult(result, { storeRelatedTags=true, excludedTags }={})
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

        return getSearchResults(result, { excludedTags });
    }

    // Create our own popularity sort.  It sorts in the background, and pages are filled in as works are counted.
    _createPopularityPages()
    {
        let mode = this._popularityMode;
        let tags = this._searchTags ?? "";
        let unsupportedReason = getTiersUnsupportedReason({
            tags,
            searchMode: this.url.searchParams.get("s_mode"),
        });

        let popularityPages = new PopularityPages({
            dataSource: this,
            mode,
            useTiers: unsupportedReason == null,
            loadWholeSearch: unsupportedReason == "already-tiered",
            useRegularSearch: tags != "",
            config: {
                // This is the same filter Pixiv uses for Premium users.
                minBookmarks: parseInt(this.url.searchParams.get("blt")) || 0,
            },
            fetchPage: (args) => this._fetchPopularityPage(args),

            // The recent crawl only looks at recent works, so don't add others.
            getIndexedWorks: mode == "hybrid"?
                () => ppixiv.popularityIndexes.getWorksForSearch({ tags, params: this.url.searchParams }):null,

            // Changes to this don't affect works that are already loaded, so works don't disappear.  Check
            // bookmarkData first, since _hideBookmarked is slow and this can be called for a lot of works.
            isHidden: ({ bookmarkData }) => bookmarkData != null && this._hideBookmarked,
        });

        if(mode == "hybrid" && unsupportedReason == "title-search")
            popularityPages.showMessage("Popular works can't be found by title or caption.  Sorting recent works instead.");
        else if(mode == "hybrid" && unsupportedReason == "exact-groups")
            popularityPages.showMessage("Popular works can't be found by exact tags with \"or\" or parentheses.  Sorting recent works instead.");

        return popularityPages;
    }

    // Load a search page for PopularityPages.
    async _fetchPopularityPage({ tier, page, signal, retry: retryingPage=false })
    {
        if(retryingPage)
            await helpers.other.sleep(2000, { signal });

        let tags = this._searchTags ?? "";
        if(tier != null)
            tags = getTierSearch(tags, tier);

        // Remove filters that only work with Premium.  We handle the bookmark count ourself.
        let apiArgs = { q: tags, order: "date_d", blt: null, bgt: null };

        // Exact searches only match the plain users入り tags.  Search for regular tags and check them below.
        let checkExactTags = tier != null && this._searchTags && this.url.searchParams.get("s_mode") == "tag_full";
        if(checkExactTags)
            apiArgs.s_mode = "s_tag";

        let { url, args, excludedTags } = this._getSearchRequest({ tags, page, apiArgs });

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
        {
            popular = [...result.body.popular?.permanent ?? [], ...result.body.popular?.recent ?? []];
            popular = popular.filter(({ tags }) => !hasExcludedTags(tags ?? [], excludedTags));
        }

        // Related tags for tier searches are for the users入り tag.
        let { data: illusts, lastPage } = this._handleSearchResult(result, { storeRelatedTags: tier == null, excludedTags });
        if(checkExactTags)
            illusts = illusts.filter(({ tags }) => hasExactTags(tags ?? [], this._searchTags));

        return {
            mediaIds: await this._registerPopularityWorks(illusts, { cached }),
            popularMediaIds: await this._registerPopularityWorks(popular, { cached }),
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

    // Register works from a search page, and return their media IDs.  If cached is true, this is an older
    // response.
    async _registerPopularityWorks(illusts, { cached })
    {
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

        return await ppixiv.mediaCache.addMediaInfosPartial(illusts, "normal");
    }

    // Show bookmark counts on thumbnails when we're sorting by them.
    getThumbnailLabel(mediaId)
    {
        return this._popularityPages? this._popularityPages.getThumbnailLabel(mediaId):super.getThumbnailLabel(mediaId);
    }

    get pageTitle()
    {
        return this.title;
    }

    getDisplayingText()
    {
        return this.displayingTags ?? (this._popularityMode != null? "Popular works":"Search works");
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
                    ${ helpers.createBoxLink({label: "Rank by",    classes: ["rank-button"] }) }
                    ${ helpers.createBoxLink({label: "# Bookmarks",    classes: ["bookmark-count-button", "premium-only"] }) }
                    ${ helpers.createBoxLink({label: "Time",    classes: ["time-ago-button"] }) }
                    ${ helpers.createBoxLink({label: "Hide AI",    popup: "Show or hide AI works",   dataType: "hide-ai" }) }
                    ${ helpers.createBoxLink({label: "Hide bookmarked", popup: "Show or hide works you've bookmarked", dataType: "hide-bookmarked" }) }
                    ${ helpers.createBoxLink({label: "More filters",    classes: ["more-filters-button"] }) }

                    <div class=search-actions>
                        ${ helpers.createBoxLink({label: "Index", popup: "Count bookmarks ahead of time, so Popular is faster", classes: ["popularity-index-button"]}) }
                        ${ helpers.createBoxLink({label: "Reset", popup: "Clear all search options", classes: ["reset-search"] }) }
                    </div>
                </div>
            </div>
        `});

        this.dataSource = dataSource;
        this.dataSource.addEventListener("updated", () => this.refresh(), this._signal);

        dataSource.setupDropdown(this.querySelector(".ages-button"), [{
            createOptions: { label: "Everything",  dataset: { default: true } },
            setupOptions: { fields: {mode: null} },
        }, {
            createOptions: { label: "All-ages only", dataset: { shortLabel: "All ages" } },
            setupOptions: { fields: {mode: "safe"} },
        }, {
            createOptions: { label: "R18 only", classes: ["r18"], dataset: { shortLabel: "R18" } },
            setupOptions: { fields: {mode: "r18"} },
        }]);

        // The bookmark count filter normally needs premium, but our popularity sort supports it for
        // everyone.  If the user doesn't have premium, remove it when returning to a regular sort, since
        // it won't do anything and the button to remove it will be hidden.
        let usingPopularitySort = dataSource._popularityMode != null;
        if(usingPopularitySort)
            this.querySelector(".bookmark-count-button").classList.remove("premium-only");
        let clearPopularitySort = {"#popsort": null, "#rank": null};
        if(!ppixiv.pixivInfo.premium)
            clearPopularitySort = { ...clearPopularitySort, blt: null, bgt: null };

        dataSource.setupDropdown(this.querySelector(".sort-button"), [{
            createOptions: { label: "Newest",              dataset: { default: true } },
            setupOptions: { fields: {order: null, ...clearPopularitySort}, defaults: {order: "date_d"} }
        }, {
            createOptions: { label: "Oldest" },
            setupOptions: { fields: {order: "date", ...clearPopularitySort} }
        }, {
            // These are our own sorts, which don't need premium.  See popularity-sort.js.
            createOptions: {
                label: "Popular",
                explanation: "The most bookmarked works of all time",
                dataset: { shortLabel: "Popular" },
            },
            setupOptions: { fields: {order: null, "#popsort": "hybrid"} }
        },
        // This doesn't work without any tags.
        ...dataSource._searchTags? [{
            createOptions: {
                label: "Popular recent",
                explanation: "The most bookmarked of the newest works",
                dataset: { shortLabel: "Popular recent" },
            },
            setupOptions: { fields: {order: null, "#popsort": "crawl"} }
        }]:[], {
            createOptions: { label: "Popular on Pixiv",    classes: ["premium-only"] },
            setupOptions: { fields: {order: "popular_d", "#popsort": null, "#rank": null} }
        }, {
            createOptions: { label: "Popular with men",    classes: ["premium-only"] },
            setupOptions: { fields: {order: "popular_male_d", "#popsort": null, "#rank": null} }
        }, {
            createOptions: { label: "Popular with women",  classes: ["premium-only"] },
            setupOptions:  { fields: {order: "popular_female_d", "#popsort": null, "#rank": null} }
        }]);

        // Choose how works are ordered by our popularity sort.
        let rankButton = this.querySelector(".rank-button");
        rankButton.hidden = !usingPopularitySort;
        setupRankDropdown(dataSource, rankButton);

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

        this.querySelector(".popularity-index-button").addEventListener("click", (e) => {
            e.preventDefault();
            new PopularityIndexDialog({ searchUrl: this.dataSource.url });
        });

        // Hide "Hide AI" if the user's global setting hides it.  This API doesn't really
        // make sense, it would be a lot cleaner if the global setting just set the default.
        if(ppixiv.pixivInfo.hideAiWorks)
            this.root.querySelector(`[data-type='hide-ai']`).hidden = true;

        // Filters that aren't used as often are grouped together.
        dataSource.setupFilterGroups(this.querySelector(".more-filters-button"), [{
            label: "Type",
            items: [{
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
            }],
        }, {
            // The fields in the URL ("tc") and the fields in the API ("s_tc") don't match
            // up (they used to).  We'll adjust the API parameters in loadPageInternal.
            label: "Search in",
            items: [{
                createOptions: { label: "Tags",              dataset: { default: true } },
                setupOptions: { fields: {s_mode: "tag"} },
            }, {
                // On Pixiv's page, this mode goes to a legacy path-based URL scheme.  We
                // don't do that.  This will cause this particular search mode to not match
                // up with the underlying page's URLs, but this one's too obscure and annoying
                // to bother with.
                createOptions: { label: "Exact tags" },
                setupOptions:  { fields: {s_mode: "tag_full"} },
            }, {
                createOptions: { label: "Title, caption" },
                setupOptions:  { fields: {s_mode: "tc"} },
            }, {
                createOptions: { label: "Tags, title, caption" },
                setupOptions:  { fields: {s_mode: "tag_tc"} },
            }],
        }, {
            label: "Image size",
            items: [{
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
            }],
        }, {
            label: "Aspect",
            items: [{
                createOptions: {label: "All",               dataset: { default: true } },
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
            }],
        }, {
            label: "Bookmarked",
            classes: ["premium-only"],
            items: [{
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
            }],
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
            createOptions: { label: "1,000+",            dataType: "bookmarks-1000" },
            setupOptions: { fields: {blt: 1000, bgt: null} },
        }, {
            createOptions: { label: "2,500+",            dataType: "bookmarks-2500" },
            setupOptions: { fields: {blt: 2500, bgt: null} },
        }, {
            createOptions: { label: "5,000+",            dataType: "bookmarks-5000" },
            setupOptions: { fields: {blt: 5000, bgt: null} },
        }, {
            createOptions: { label: "10,000+",           dataType: "bookmarks-10000" },
            setupOptions: { fields: {blt: 10000, bgt: null} },
        }, {
            createOptions: { label: "50,000+",           dataType: "bookmarks-50000" },
            setupOptions: { fields: {blt: 50000, bgt: null} },
        }], { customFilter: MinBookmarksInput });

        // The time-ago dropdown has a custom layout, so create it manually.
        new DropdownMenuOpener({
            button: this.querySelector(".time-ago-button"),
            getOtherLabel: () => DateRangeInput.getLabel(dataSource),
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
                new DateRangeInput({ container: dropdown.root, dataSource });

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
                let lastMonth = helpers.other.addMonths(new Date(), -1);
                let lastYear = helpers.other.addMonths(new Date(), -12);
                setDateFilter("time-week", lastWeek, tomorrow);
                setDateFilter("time-month", lastMonth, tomorrow);
                setDateFilter("time-year", lastYear, tomorrow);
                for(let yearsAgo = 1; yearsAgo <= 7; ++yearsAgo)
                {
                    let startYear = helpers.other.addMonths(new Date(), -(yearsAgo + 1)*12);
                    let endYear = helpers.other.addMonths(new Date(), -yearsAgo*12);
                    setDateFilter("time-years-ago-" + yearsAgo, startYear, endYear);
                }

                return dropdown;
            },
        });

        // The "reset search" button removes everything in the query except search terms, and resets
        // the search type.
        this.querySelector(".reset-search").href = getSearchUrlWithoutFilters(this.dataSource.url, {
            sort: ppixiv.settings.get("new_search_sort"),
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
