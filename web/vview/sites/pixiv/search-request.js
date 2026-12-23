// Helpers for Pixiv's search API.
import { hasExcludedTags, splitExcludedTags } from '/vview/misc/search-tags.js';
import { getSearchKey } from '/vview/misc/new-works.js';
import Args from '/vview/util/args.js';

// Return the API URL and arguments to request a page of search results using the filters in a search
// page's URL.  apiArgs overrides API parameters.  If a parameter is null, it's removed.
//
// excludedTags is a list of tags that Pixiv won't exclude for us.  Pass it to getSearchResults.
export function getSearchRequest(searchUrl, { tags, page, apiArgs={} })
{
    let args = { };
    searchUrl.searchParams.forEach((value, key) => { args[key] = value; });

    args.p = page;

    // "artworks" and "illustrations" are different on the search page: "artworks" uses "/tag/TAG/artworks",
    // and "illustrations" is "/tag/TAG/illustrations?type=illust_and_ugoira".
    let searchType = searchUrl.searchParams.get("type");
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

    let searchMode = searchUrl.searchParams.get("s_mode");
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

    // Excluded tags don't work in exact tag searches.
    let excludedTags = [];
    if(args.s_mode == "s_tag_full")
    {
        let split = splitExcludedTags(tags);
        if(split.tags != "")
        {
            ({ tags, excludedTags } = split);
            args.q = tags;
        }
    }

    let url = "/ajax/search/" + apiSearchType + "/" + encodeURIComponent(tags);
    return { url, args, excludedTags };
}

// Return the works in a search response, and the number of pages and works in the search.  isEmpty is true if
// Pixiv didn't return any works, even excluded ones.
//
// /ajax/search/illustrations returns results in body.illust.
// /ajax/search/artworks returns results in body.illustManga.
// /ajax/search/manga returns results in body.manga.
export function getSearchResults({ body }, { excludedTags=[] }={})
{
    let { data, lastPage, total } = body.illust || body.illustManga || body.manga;
    let isEmpty = data.length == 0;
    data = data.filter(({ tags }) => !hasExcludedTags(tags ?? [], excludedTags));
    return { data, lastPage, total, isEmpty };
}

// Parameters that don't filter a search.
const parametersWithoutFilters = new Set(["q", "p", "order", "lang", "s_mode", "type", "mode"]);

// Return true if a search only shows some of the works for its tags.
export function searchHasFilters(searchUrl)
{
    let params = searchUrl.searchParams;
    if((params.get("type") ?? "artwork") != "artwork" || (params.get("mode") ?? "all") != "all")
        return true;

    // Searching titles and captions only is a different search, and exact searches only match some tags.  Tags
    // and captions together find everything.
    if(!["tag", "tag_tc"].includes(params.get("s_mode") ?? "tag"))
        return true;

    return [...params].some(([key, value]) => value != "" && !parametersWithoutFilters.has(key));
}

// Filters that leave out new works.  They don't have many bookmarks yet, and might be outside of a range of dates.
const filtersWithoutNewWorks = ["blt", "bgt", "scd", "ecd"];

// Return the URL for the newest works in a search.  This keeps all filters that don't leave out new works.
export function getNewestSearchUrl(searchUrl)
{
    let args = new Args(searchUrl);
    for(let key of ["order", "p", ...filtersWithoutNewWorks])
        args.query.delete(key);
    for(let key of ["popsort", "rank"])
        args.hash.delete(key);
    return args.url;
}

// Return true if a search shows the newest works first, without leaving out any that match its other filters.
export function showsNewestWorks(searchUrl)
{
    let params = searchUrl.searchParams;
    return (params.get("order") ?? "date_d") == "date_d" && !filtersWithoutNewWorks.some((key) => params.get(key));
}

// Return the keys to use with NewWorks for a search.  If the search has filters, broaderKey is the key for the
// same search without them, since that includes the same works.
export function getNewWorksKeys(searchUrl)
{
    searchUrl = getNewestSearchUrl(searchUrl);
    let params = searchUrl.searchParams;
    let searchKey = getSearchKey(params.get("q") ?? "");
    if(!searchHasFilters(searchUrl))
        return { key: searchKey, broaderKey: null };

    let isDefault = ([key, value]) => ["q", "lang"].includes(key) || value == "" ||
        value == { type: "artwork", mode: "all", s_mode: "tag" }[key];
    let filters = new URLSearchParams([...params].filter((param) => !isDefault(param)));
    filters.sort();

    // Searching titles and captions finds works that searching for tags doesn't.
    return { key: `${searchKey}?${filters}`, broaderKey: params.get("s_mode") == "tc"? null:searchKey };
}

// Return the URL to search for tags from the page at currentUrl.  If that's already a search, keep its sort and
// filters.
//
// sort is how to sort new searches: "newest", or one of our own popularity sorts.  See popularity-sort.js.
export function getTagSearchUrl(tags, currentUrl, { isSearch, sort="newest" })
{
    let args = new Args(isSearch? currentUrl:new URL("/search?s_mode=tag&type=artwork#ppixiv", currentUrl));

    // Opening the search page from the menu doesn't search for anything yet, so this is still a new search.
    let isNewSearch = !args.query.get("q")?.trim() && !args.query.has("order") && !args.hash.has("popsort");
    args.query.set("q", tags);
    if(isNewSearch)
        setNewSearchSort(args, sort);
    return args.url;
}

function setNewSearchSort(args, sort)
{
    // Without any tags, this would list popular works from all of Pixiv.
    if(sort != "newest" && args.query.get("q")?.trim())
        args.hash.set("popsort", sort);
}

// Return the URL for a search with all of its filters removed.  Only the search terms are kept, and the
// search type is reset.  sort is the same as in getTagSearchUrl.
export function getSearchUrlWithoutFilters(searchUrl, { sort="newest" }={})
{
    let url = new URL(searchUrl);
    let tags = url.searchParams.get("q");

    url.search = "";
    url.searchParams.set("s_mode", "tag");
    url.searchParams.set("type", "artwork");
    if(tags != null)
        url.searchParams.set("q", tags);

    let args = new Args(url);
    for(let key of ["popsort", "rank", "hide-bookmarked"])
        args.hash.delete(key);
    args.removeImage();
    setNewSearchSort(args, sort);
    return args.url;
}
