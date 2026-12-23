// Popularity indexes: works whose bookmarks were counted ahead of time, so our popularity sort can show them
// right away.  PopularityIndexer creates these, and PopularityIndexes stores them.
//
// An index is:
//
// {
//     id,
//     tags,            // the search, or "" for works with any tag
//     start, end,      // the first and last day, as YYYY-MM-DD, or null if there's no limit
//     minBookmarks,    // the minimum number of bookmarks we're looking for
//     everyWork,       // if true, include every work and not just ones with a users入り tag
//     state,           // "running", "paused" or "finished"
//     error,           // if we stopped because of an error, the message
//     createdAt,
//     autoUpdate,              // "daily" or "weekly", or null to only update when the user asks
//     autoUpdateStartedAt,     // the last time an automatic update was started
// }
//
// Its works are:
//
// {
//     illustId, userId, tags, createDate, width, height, illustType, xRestrict, aiType,
//     bookmarked,      // true if the user had bookmarked it
//     tier,            // the users入り tag we found it with, if any
//     bookmarkCount, viewCount, fetchedAt,
// }
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.
import { getSearchTerms } from '/vview/misc/search-tags.js';

const hourTime = 60*60*1000;
const dayTime = 24*hourTime;

// The time between automatic updates.  These are a bit short, so if the user opens Pixiv at about the same time
// each day, it's updated every time.
const autoUpdateIntervals = { daily: 20*hourTime, weekly: 7*dayTime - 4*hourTime };

// Return true if it's time to update an index automatically.
export function isUpdateDue({ autoUpdate, autoUpdateStartedAt, state, error }, { finishedAt }, { now=Date.now() }={})
{
    // Wait until it's finished the first time.
    let interval = autoUpdateIntervals[autoUpdate];
    if(interval == null || finishedAt == null)
        return false;

    // If an update stopped because of an error, try again next time.  Don't continue if the user paused it.
    if(state != "finished" && !(state == "paused" && error != null))
        return false;

    return now - Math.max(finishedAt, autoUpdateStartedAt ?? 0) >= interval;
}

// Return a work to store in an index from a work in Pixiv's search results.
export function createIndexedWork(illust, { tier })
{
    let { id, userId, tags, createDate, width, height, illustType, xRestrict, aiType, bookmarkData } = illust;
    return {
        illustId: String(id), userId: String(userId), tags: tags ?? [], createDate,
        width, height, illustType, xRestrict, aiType,
        bookmarked: bookmarkData != null,
        tier,
        bookmarkCount: null, viewCount: null, fetchedAt: null,
    };
}

// Return the day a work was posted, as YYYY-MM-DD.  Pixiv's date filters use days in Japan.
export function getPixivDay(date)
{
    return new Date(Date.parse(date) + 9*60*60*1000).toISOString().slice(0, 10);
}

// Return the time range of a date filter.  Both days are included.
export function getDateRange({ start, end })
{
    return {
        startTime: start? Date.parse(`${start}T00:00:00+09:00`):-Infinity,
        endTime: end? Date.parse(`${end}T00:00:00+09:00`) + dayTime:Infinity,
    };
}

function normalizeTag(tag)
{
    return tag.normalize("NFKC").toLowerCase();
}

function normalizeSearch(tags)
{
    return normalizeTag(tags).trim().split(/\s+/).join(" ");
}

// Return a function that checks if a work matches a search's filters other than its tags and dates.  Return
// null if the search has filters that we don't know how to check.
function getFilter(params)
{
    let checks = [];
    for(let [key, value] of params)
    {
        // minBookmarks is handled by PopularitySort, which also ignores the order.
        if(["q", "s_mode", "order", "p", "blt", "bgt", "scd", "ecd", "lang"].includes(key) || value == "")
            continue;

        // illustType is 0 for illustrations, 1 for manga and 2 for animations.
        if(key == "type")
        {
            let check = {
                artwork: () => true,
                illust_ugoira: ({ illustType }) => illustType != 1,
                manga: ({ illustType }) => illustType == 1,
                ugoira: ({ illustType }) => illustType == 2,
            }[value];
            if(check == null)
                return null;
            checks.push(check);
        }
        else if(key == "mode" && value == "safe")
            checks.push(({ xRestrict }) => !xRestrict);
        else if(key == "mode" && value == "r18")
            checks.push(({ xRestrict }) => xRestrict > 0);
        else if(key == "ai_type" && value == "1")
            checks.push(({ aiType }) => aiType != 2);
        else if(key == "ratio" && value == "0.5")
            checks.push(({ width, height }) => width / height >= 3/2);
        else if(key == "ratio" && value == "-0.5")
            checks.push(({ width, height }) => width / height <= 2/3);
        else if(key == "ratio" && value == "0")
            checks.push(({ width, height }) => width == height);
        else if(key == "wlt")
            checks.push(({ width }) => width >= Number(value));
        else if(key == "hlt")
            checks.push(({ height }) => height >= Number(value));
        else if(key == "wgt")
            checks.push(({ width }) => width <= Number(value));
        else if(key == "hgt")
            checks.push(({ height }) => height <= Number(value));
        else
            return null;
    }
    return (work) => checks.every((check) => check(work));
}

// Return a function that checks if a work in an index matches a search's tags, and whether that's exactly the
// same as what Pixiv would find.  Return null if the index can't be used.
function getTagFilter(index, { tags, searchMode })
{
    let sameTags = normalizeSearch(index.tags) == normalizeSearch(tags);

    // Searching titles and captions also finds other works, but works in the index still match.
    if(sameTags && searchMode != "tag_full")
        return { matches: () => true, exact: searchMode == "tag" };

    // Otherwise, check tags ourself.  This isn't possible for searches with "or" or parentheses.
    let search = getSearchTerms(tags), indexed = getSearchTerms(index.tags);
    if(search == null || indexed == null)
        return null;

    // The index must have everything the search is looking for.
    if(!indexed.tags.every((tag) => search.tags.includes(tag)) ||
       !indexed.excludedTags.every((tag) => search.excludedTags.includes(tag)))
        return null;

    // We know that works in the index match the index's own tags, except that they may only match a part of a
    // tag, which isn't enough for exact searches.
    let exactTags = searchMode == "tag_full";
    let tagsToCheck = exactTags? search.tags:search.tags.filter((tag) => !indexed.tags.includes(tag));
    let excludedToCheck = search.excludedTags.filter((tag) => !indexed.excludedTags.includes(tag));
    return {
        exact: sameTags,
        matches: (work) => {
            let workTags = work.tags.map(normalizeTag);
            let hasTag = (tag) => exactTags? workTags.includes(tag):workTags.some((workTag) => workTag.includes(tag));
            return tagsToCheck.every(hasTag) && !excludedToCheck.some(hasTag);
        },
    };
}

// See if an index is useful for a search.  params is the search's URLSearchParams.  Return null if it isn't,
// otherwise:
//
// {
//     matches,     // matches(work) returns true if a work in the index is a result of the search
//     complete,    // true if everything the search would find is in the index, if the index looked for it
// }
export function matchIndex(index, { tags, params })
{
    let searchMode = params.get("s_mode") || "tag";
    if(!["tag", "tag_full", "tag_tc"].includes(searchMode))
        return null;

    let filter = getFilter(params);
    let tagFilter = getTagFilter(index, { tags, searchMode });
    if(filter == null || tagFilter == null)
        return null;

    let { startTime, endTime } = getDateRange({ start: params.get("scd"), end: params.get("ecd") });
    let indexRange = getDateRange(index);
    if(startTime >= indexRange.endTime || endTime <= indexRange.startTime)
        return null;

    return {
        complete: tagFilter.exact && startTime >= indexRange.startTime && endTime <= indexRange.endTime,
        matches: (work) => {
            let time = Date.parse(work.createDate);
            return time >= startTime && time < endTime && filter(work) && tagFilter.matches(work);
        },
    };
}
