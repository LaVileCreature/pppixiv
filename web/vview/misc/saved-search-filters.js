// The sort and filters that are kept with a saved search.
//
// These are parameters of the search page, such as { mode: "safe", blt: "1000", "#popsort": "hybrid" }.  Names
// starting with "#" are in the hash.  Times that depend on today's date are stored by name, like
// { time: "week" }, so they don't become outdated.
import Args from '/vview/util/args.js';
import { addMonths } from '/vview/util/other.js';
import { formatCountRange, formatDateRange } from '/vview/util/strings.js';

// Parameters that aren't filters.
const ignoredParameters = new Set(["q", "p", "lang"]);

// Parameters that are the same as not setting them.
const defaultParameters = { s_mode: "tag", type: "artwork", mode: "all", order: "date_d" };

// Our own hash parameters that are filters.  Others are things like the image being viewed.
const hashParameters = ["popsort", "rank", "hide-bookmarked"];

// Return the time filters that depend on today's date, as [start, end] in YYYY-MM-DD format.
//
// The time filter is a range, but I'm not sure what time zone it filters in (presumably either JST or UTC).  For
// recent works, set the end date a day in the future to make sure we don't filter out posts today.
export function getTimePeriods(now=new Date())
{
    let addDays = (days) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
    let formatDate = (date) => [
        date.getFullYear().toString().padStart(4, "0"),
        (date.getMonth() + 1).toString().padStart(2, "0"),
        date.getDate().toString().padStart(2, "0"),
    ].join("-");

    let periods = {
        week: [addDays(-7), addDays(1)],
        month: [addMonths(now, -1), addDays(1)],
        year: [addMonths(now, -12), addDays(1)],
    };
    for(let years = 1; years <= 7; ++years)
        periods[`years-ago-${years}`] = [addMonths(now, -(years + 1)*12), addMonths(now, -years*12)];

    return Object.fromEntries(Object.entries(periods).map(([name, dates]) => [name, dates.map(formatDate)]));
}

// Return the filters in a search page's URL.  Return null if there aren't any and it's sorted like new searches
// are, which is defaultSort.  See getTagSearchUrl.
export function getSearchFilters(searchUrl, { defaultSort="newest", now=new Date() }={})
{
    let args = new Args(searchUrl);
    let filters = { };
    for(let [key, value] of args.query)
    {
        if(value != "" && !ignoredParameters.has(key) && value != defaultParameters[key])
            filters[key] = value;
    }

    for(let key of hashParameters)
    {
        let value = args.hash.get(key);
        if(value)
            filters[`#${key}`] = value;
    }

    // Our own sorts replace Pixiv's.
    let sort = filters["#popsort"] ?? filters.order ?? "newest";
    if(filters["#popsort"] != null)
        delete filters.order;
    else
        delete filters["#rank"];

    let [period] = Object.entries(getTimePeriods(now)).
        find(([, [start, end]]) => filters.scd == start && filters.ecd == end) ?? [];
    if(period != null)
    {
        delete filters.scd;
        delete filters.ecd;
        filters.time = period;
    }

    let isOnlySort = Object.keys(filters).every((key) => key == "order" || key == "#popsort");
    if(isOnlySort && sort == defaultSort)
        return null;

    // If this is sorted by newest, remember that instead of using whatever the default is later.
    if(sort == "newest")
        filters.order = "date_d";
    return filters;
}

// Return the URL of a saved search.
export function getSavedSearchUrl(tags, filters, { now=new Date() }={})
{
    let args = new Args(new URL("/search?s_mode=tag&type=artwork#ppixiv", ppixiv.plocation));
    args.query.set("q", tags);

    let { time, ...parameters } = filters;
    let [scd, ecd] = getTimePeriods(now)[time] ?? [];
    if(scd != null)
        parameters = { ...parameters, scd, ecd };

    // This is the default, and the search page doesn't include it.
    if(parameters.order == "date_d")
        delete parameters.order;

    for(let [key, value] of Object.entries(parameters))
    {
        if(key.startsWith("#"))
            args.hash.set(key.substr(1), value);
        else
            args.query.set(key, value);
    }
    return args.url;
}

export function isSameFilters(lhs, rhs)
{
    let serialize = (filters) => JSON.stringify(Object.entries(filters ?? {}).sort());
    return serialize(lhs) == serialize(rhs);
}

const labels = {
    "#popsort": { hybrid: "Popular", crawl: "Popular recent" },
    "#rank": { day: "Per day", view: "Per view" },
    order: {
        date_d: "Newest", date: "Oldest", popular_d: "Popular on Pixiv",
        popular_male_d: "Popular with men", popular_female_d: "Popular with women",
    },
    mode: { safe: "All ages", r18: "R18" },
    type: { illust_ugoira: "Illustrations", manga: "Manga", ugoira: "Animations" },
    s_mode: { tag_full: "Exact tags", tc: "Title, caption", tag_tc: "Tags, title, caption" },
    time: { week: "This week", month: "This month", year: "This year" },
    ratio: { "0.5": "Landscape", "-0.5": "Portrait", "0": "Square" },
    wib: { 1: "Bookmarked", 2: "Public bookmarks", 3: "Private bookmarks" },
    ai_type: { 1: "No AI" },
    "#hide-bookmarked": { 1: "Not bookmarked" },
};

// Return a short description of each filter.
export function describeFilters(filters)
{
    let { time, wlt, wgt } = filters;
    let getLabel = (key) => labels[key][filters[key]];

    let yearsAgo = time?.match(/^years-ago-(\d+)$/)?.[1];
    let size = null;
    if(wlt || wgt || filters.hlt || filters.hgt)
        size = wlt == 3000? "High-res":wlt == 1000 && wgt == 2999? "Medium-res":wgt == 999? "Low-res":"Image size";

    return [
        getLabel("#popsort") ?? getLabel("order"),
        getLabel("#rank"),
        getLabel("mode"),
        getLabel("type"),
        formatCountRange(filters.blt, filters.bgt),
        yearsAgo != null? `${yearsAgo} ${yearsAgo == 1? "year":"years"} ago`:getLabel("time"),
        formatDateRange(filters.scd, filters.ecd),
        getLabel("s_mode"),
        size,
        getLabel("ratio"),
        getLabel("wib"),
        getLabel("ai_type"),
        getLabel("#hide-bookmarked"),
    ].filter((label) => label != null);
}
