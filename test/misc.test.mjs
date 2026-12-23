import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSettings } from './lib/browser.mjs';
import { mergeSelectedTags } from '../web/vview/misc/bookmark-tag-changes.js';
import { parseWebUrl, resolvePixivLink } from '../web/vview/util/web-url.js';
import { requiredForFollows } from '../web/vview/util/recaptcha.js';
import { changeSearchTag, hasExcludedTags, splitExcludedTags } from '../web/vview/misc/search-tags.js';
import { downloadFiles } from '../web/vview/misc/download-files.js';
import NewWorks, { getSearchKey } from '../web/vview/misc/new-works.js';

const { splitSearchTags } = await import('../web/vview/util/pixiv.js');
const { addMonths } = await import('../web/vview/util/other.js');
const {
    getNewestSearchUrl, getNewWorksKeys, getSearchRequest, getSearchResults, getSearchUrlWithoutFilters, getTagSearchUrl,
    searchHasFilters, showsNewestWorks,
} =
    await import('../web/vview/sites/pixiv/search-request.js');
const { default: EncodeMKV } = await import('../web/vview/misc/encode-mkv.js');
const { default: SavedSearchTags } = await import('../web/vview/misc/saved-search-tags.js');

// Like KeyStorage, but in memory.
function makeStorage(values={})
{
    let data = new Map(Object.entries(values));
    return {
        data,
        get: async(key) => data.get(key),
        getAll: async() => new Map(data),
        set: async(key, value) => { data.set(key, value); },
        multiSet: async(items) => { for(let [key, value] of Object.entries(items)) data.set(key, value); },
        clear: async() => data.clear(),
        deleteMatching: async(matches) => {
            for(let [key, value] of [...data])
                if(matches(value))
                    data.delete(key);
        },
    };
}

test("bookmark tags changed elsewhere are kept", () => {
    let merge = (savedTags, previousTags, selectedTags) => mergeSelectedTags({ savedTags, previousTags, selectedTags });
    assert.deepEqual(merge(["a", "b"], ["a"], ["a"]), ["a", "b"]);
    assert.deepEqual(merge(["a", "b"], ["a", "b"], ["b"]), ["b"]);
    assert.deepEqual(merge(["a"], ["a"], ["a", "c"]), ["a", "c"]);
    assert.deepEqual(merge(["a", "b"], ["a"], ["c"]), ["b", "c"]);
});

test("only web links are allowed", () => {
    let base = "https://www.pixiv.net/users/1";
    assert.equal(parseWebUrl("javascript:alert(1)", base), null);
    assert.equal(parseWebUrl("https://", base), null);
    assert.equal(parseWebUrl(undefined), null);
    assert.equal(parseWebUrl("/artworks/1", base).href, "https://www.pixiv.net/artworks/1");

    assert.equal(resolvePixivLink("/jump.php?https%3A%2F%2Fexample.com%2Fa", base), "https://example.com/a");
    assert.equal(resolvePixivLink("/jump.php?url=https%3A%2F%2Fexample.com%2Fa", base), "https://example.com/a");
    assert.equal(resolvePixivLink("/jump.php?javascript%3Aalert(1)", base), null);
    assert.equal(resolvePixivLink("/jump.php?%E0%A4%A", base), null);
    assert.equal(resolvePixivLink("https://example.com/b", base), "https://example.com/b");
});

test("recaptcha flags", () => {
    assert.equal(requiredForFollows({ recaptcha_follow_user: true }), true);
    assert.equal(requiredForFollows({ "7f18dc2": true }), true);
    assert.equal(requiredForFollows({ "7f18dc2": false, other: true }), false);
    assert.equal(requiredForFollows(null), false);
});

test("adding and excluding tags in a search", () => {
    let add = (search, tag) => changeSearchTag(search, tag);
    let exclude = (search, tag) => changeSearchTag(search, tag, { exclude: true });
    assert.equal(add("a", "b"), "a b");
    assert.equal(exclude("a", "b"), "a -b");
    assert.equal(add("a b", "B"), null);
    assert.equal(exclude("a -b", "b"), null);

    // Opposite tags are replaced.
    assert.equal(add("a -b c", "b"), "a b c");
    assert.equal(exclude("a b　c", "b"), "a -b c");
    assert.equal(exclude("a -b", "a"), null);
    assert.equal(exclude("a", "a"), null);

    // Tags added to the end apply to the whole search.
    assert.equal(exclude("a or b", "a"), "a or b -a");
    assert.equal(add("(a b) c", "b"), "(a b) c b");
    assert.equal(add("(a or b) c", "c"), null);
    assert.equal(add("abc(def) g", "abc(def)"), null);
});

test("excluded tags in exact searches", () => {
    assert.deepEqual(splitExcludedTags("a -B (c or d) -e"), { tags: "a (c or d)", excludedTags: ["b", "e"] });
    assert.deepEqual(splitExcludedTags("a"), { tags: "a", excludedTags: [] });
    assert.equal(hasExcludedTags(["x", "B"], ["b"]), true);
    assert.equal(hasExcludedTags(["x", "bc"], ["b"]), false);

    let search = (q, mode) => new URL(`https://www.pixiv.net/search?type=artwork&s_mode=${mode}&q=${q}`);
    let { url, args, excludedTags } = getSearchRequest(search("a -b", "tag_full"), { tags: "a -b", page: 2 });
    assert.equal(url, "/ajax/search/artworks/a");
    assert.deepEqual([args.q, args.p, excludedTags], ["a", 2, ["b"]]);
    let works = [{ id: "1", tags: ["a"] }, { id: "2", tags: ["a", "b"] }, { id: "3" }];
    let { data, lastPage } = getSearchResults({ body: { illustManga: { data: works, lastPage: 5 } } }, { excludedTags });
    assert.deepEqual([data.map(({ id }) => id), lastPage], [["1", "3"], 5]);

    // This isn't the end of the search if everything is excluded.
    let getPage = (data) => getSearchResults({ body: { illust: { data, lastPage: 5 } } }, { excludedTags });
    assert.deepEqual([getPage(works.slice(1, 2)).data, getPage(works.slice(1, 2)).isEmpty], [[], false]);
    assert.equal(getPage([]).isEmpty, true);

    // Pixiv does this for other searches.
    assert.deepEqual(getSearchRequest(search("a -b", "tag"), { tags: "a -b", page: 1 }).excludedTags, []);
});

test("resetting a search only keeps the tags", () => {
    globalThis.ppixiv = { plocation: location };
    let filters = "&s_mode=tag_full&type=manga&mode=r18&order=popular_d&scd=2026-01-01&ecd=2026-02-01&wlt=1200&hlt=900" +
        "&ratio=0.5&ai_type=1&blt=500&bgt=1000&p=3";
    let hash = "#ppixiv?popsort=hybrid&rank=rate&hide-bookmarked=1&view=illust&illust_id=5&page=2";
    let url = getSearchUrlWithoutFilters(`https://www.pixiv.net/search?q=a%20-b${filters}${hash}`);
    assert.equal(url.href, "https://www.pixiv.net/search?s_mode=tag&type=artwork&q=a+-b#ppixiv");

    // Reset to the default sort for new searches.
    url = getSearchUrlWithoutFilters(`https://www.pixiv.net/search?q=a${filters}${hash}`, { sort: "crawl" });
    assert.equal(url.href, "https://www.pixiv.net/search?s_mode=tag&type=artwork&q=a#ppixiv?popsort=crawl");
    url = getSearchUrlWithoutFilters(`https://www.pixiv.net/search?s_mode=tag#ppixiv`, { sort: "crawl" });
    assert.equal(url.href, "https://www.pixiv.net/search?s_mode=tag&type=artwork#ppixiv");
});

test("new searches use the default sort", () => {
    let search = (path, { tags="a b", isSearch=path.startsWith("/search"), sort="hybrid" }={}) => {
        let url = getTagSearchUrl(tags, new URL(path, "https://www.pixiv.net"), { isSearch, sort });
        return url.href.replace("https://www.pixiv.net/search?", "");
    };

    assert.equal(search("/artworks/1#ppixiv?page=2"), "s_mode=tag&type=artwork&q=a+b#ppixiv?popsort=hybrid");
    assert.equal(search("/artworks/1#ppixiv", { sort: "newest" }), "s_mode=tag&type=artwork&q=a+b#ppixiv");
    assert.equal(search("/artworks/1#ppixiv", { tags: "" }), "s_mode=tag&type=artwork&q=#ppixiv");

    // The search page doesn't have any tags at first, but filters can already be set.
    assert.equal(search("/search?s_mode=tag&type=manga#ppixiv"), "s_mode=tag&type=manga&q=a+b#ppixiv?popsort=hybrid");
    assert.equal(search("/search?s_mode=tag&type=manga&order=date#ppixiv"), "s_mode=tag&type=manga&order=date&q=a+b#ppixiv");

    // Searching from another search keeps its sort, including if it's the newest works.
    assert.equal(search("/search?q=c&mode=safe#ppixiv"), "q=a+b&mode=safe#ppixiv");
    assert.equal(search("/search?q=c#ppixiv?popsort=crawl&rank=day"), "q=a+b#ppixiv?popsort=crawl&rank=day");
});

test("which searches have filters", () => {
    let hasFilters = (query) => searchHasFilters(new URL(`https://www.pixiv.net/search?q=a&${query}`));
    for(let query of ["", "s_mode=tag&type=artwork", "p=2&order=date_d", "s_mode=tag_tc", "mode=all&scd="])
        assert.equal(hasFilters(query), false, query);
    for(let query of ["type=manga", "mode=safe", "s_mode=tag_full", "s_mode=tc", "scd=2026-01-01", "blt=100", "ai_type=1"])
        assert.equal(hasFilters(query), true, query);
});

test("full-width spaces separate search tags", () => {
    assert.deepEqual(splitSearchTags("a　b　c d"), ["a", "b", "c", "d"]);
});

test("adding months", () => {
    let addMonthsTo = (year, month, day, months) => addMonths(new Date(year, month - 1, day), months).toDateString();
    assert.equal(addMonthsTo(2026, 3, 31, -1), "Sat Feb 28 2026");
    assert.equal(addMonthsTo(2028, 2, 29, -12), "Sun Feb 28 2027");
    assert.equal(addMonthsTo(2026, 1, 15, -1), "Mon Dec 15 2025");
    assert.equal(addMonthsTo(2026, 12, 31, 2), "Sun Feb 28 2027");
});

test("new works since the last visit", async() => {
    const minute = 60*1000;
    let now = 1000*minute;
    let storage = makeStorage();
    let newWorks = new NewWorks({ storage, now: () => now });
    let key = getSearchKey(" A　b ");
    assert.equal(key, "search/a b");

    // Nothing is new the first time.
    assert.equal(await newWorks.getCount(key), null);
    assert.equal(await newWorks.visit(key, ["10", "9"]), null);

    // Checking doesn't count as a visit.
    let checkedAt = now;
    assert.deepEqual(await newWorks.check(key, ["12", "11", "10"]), { count: 2, hasMore: false, checkedAt });
    assert.deepEqual(await newWorks.check(key, ["12", "11", "10"]), { count: 2, hasMore: false, checkedAt });

    now += 60*minute;
    assert.equal(await newWorks.getBaseline(key), 10);
    assert.deepEqual(await newWorks.getCount(key), { count: 2, hasMore: false, checkedAt });
    assert.equal(await newWorks.visit(key, ["12", "11", "10"]), 10);
    assert.deepEqual(await newWorks.getCount(key), { count: 0, hasMore: false, checkedAt });

    // Reloading soon after keeps the marks.
    now += 10*minute;
    assert.equal(await newWorks.visit(key, ["13", "12"]), 10);
    assert.equal((await newWorks.check(key, ["13"])).count, 0);

    // Older results, such as from a filtered search, don't move this backwards.
    now += 60*minute;
    assert.equal(await newWorks.visit(key, ["3"]), 13);
    now += 60*minute;
    assert.equal(await newWorks.visit(key, []), 13);

    // Lists that haven't been visited for a year are forgotten.
    now += 366*24*60*minute;
    await new NewWorks({ storage, now: () => now }).visit("other", ["1"]);
    assert.deepEqual([...storage.data.keys()], ["other"]);
});

test("new works in searches with filters", async() => {
    const hour = 60*60*1000;
    let now = 1000*hour;
    let newWorks = new NewWorks({ storage: makeStorage(), now: () => now });
    let search = (query) => new URL(`https://www.pixiv.net/search?q=a%20B&${query}`);

    let { key, broaderKey } = getNewWorksKeys(search("type=manga&s_mode=tag&mode=r18&order=popular_d&blt=100&lang=en"));
    assert.equal(key, "search/a b?mode=r18&type=manga");
    assert.equal(broaderKey, "search/a b");
    assert.deepEqual(getNewWorksKeys(search("mode=all&blt=100")), { key: "search/a b", broaderKey: null });
    assert.deepEqual(getNewWorksKeys(search("s_mode=tc")), { key: "search/a b?s_mode=tc", broaderKey: null });

    // The first check starts counting.
    assert.equal((await newWorks.check(key, ["10"], { broaderKey })).count, 0);
    now += hour;
    assert.deepEqual(await newWorks.check(key, ["12", "11"], { broaderKey }), { count: 2, hasMore: true, checkedAt: now });
    assert.equal((await newWorks.check(key, ["12", "11"], { broaderKey, isLastPage: true })).hasMore, false);

    // Looking at the same search without filters shows these works too.
    assert.equal(await newWorks.visit(broaderKey, ["13", "12"]), null);
    assert.equal((await newWorks.getCount(key, { broaderKey })).count, 0);
    assert.equal((await newWorks.check(key, ["14", "12"], { broaderKey })).count, 1);

    // The other way around, there can still be new works.
    now += hour;
    assert.equal(await newWorks.visit(key, ["15", "14"], { broaderKey }), 13);
    now += hour;
    assert.equal(await newWorks.getBaseline(key, { broaderKey }), 15);
    assert.equal(await newWorks.getBaseline(broaderKey), 13);
});

test("which searches show new works", () => {
    let search = (query) => new URL(`https://www.pixiv.net/search?q=a${query}`);
    for(let query of ["", "&order=date_d", "&mode=safe&type=manga", "&blt=&scd="])
        assert.equal(showsNewestWorks(search(query)), true, query);
    for(let query of ["&order=date", "&order=popular_d", "&blt=100", "&bgt=100", "&scd=2026-01-01", "&ecd=2026-01-01"])
        assert.equal(showsNewestWorks(search(query)), false, query);

    let url = getNewestSearchUrl(search("&mode=safe&blt=100&scd=2026-01-01&p=2&order=date#ppixiv?popsort=hybrid&rank=day&hide-bookmarked=1"));
    assert.equal(url.href, "https://www.pixiv.net/search?q=a&mode=safe#ppixiv?hide-bookmarked=1");
});

test("failed downloads are retried, and finished ones are kept", async() => {
    let attempts = [], failing = new Map([[1, 1], [3, 99]]);
    let download = async(index) => {
        attempts.push(index);
        let failures = failing.get(index) ?? 0;
        if(failures > 0)
        {
            failing.set(index, failures - 1);
            throw new Error("Request error");
        }
        return `file ${index}`;
    };

    let progress = [];
    let results = new Array(5).fill(null);
    let failed = await downloadFiles(results, { download, sleep: async() => { }, onProgress: ({ done }) => progress.push(done) });
    assert.deepEqual(failed.map(({ index }) => index), [3]);
    assert.equal(failed[0].error.message, "Request error");
    assert.deepEqual(results, ["file 0", "file 1", "file 2", null, "file 4"]);
    assert.equal(attempts.filter((index) => index == 3).length, 3);
    assert.equal(progress.at(-1), 4);

    // Trying again only loads what's missing.
    failing.clear();
    attempts.length = 0;
    assert.deepEqual(await downloadFiles(results, { download, sleep: async() => { } }), []);
    assert.deepEqual(attempts, [3]);
    assert.ok(results.every((result) => result != null));
});

test("downloads give up if nothing works", async() => {
    let attempts = 0;
    let results = new Array(50).fill(null);
    let failed = await downloadFiles(results, { download: async() => { ++attempts; throw new Error("Offline"); }, sleep: async() => { } });
    assert.equal(failed.length, 50);
    assert.ok(attempts <= 15, `${attempts} attempts`);
    assert.ok(failed.every(({ error }) => error.message == "Offline"));
});

test("saved animations have a duration", async() => {
    let encoder = new EncodeMKV(100, 50);
    encoder.add(new ArrayBuffer(4), 100);
    encoder.add(new ArrayBuffer(4), 250);
    encoder.add(new ArrayBuffer(4), 0);
    let file = Buffer.from(await encoder.build().arrayBuffer());

    // The duration is a float after its ID and a 5-byte length.
    let pos = file.indexOf(Buffer.from([0x44, 0x89]));
    assert.equal(file.readFloatBE(pos + 2 + 5), 350);
});

test("saved search groups", (t) => {
    let messages = [];
    let settings = makeSettings({ "recent-tag-searches": ["a", null, "b"] });
    globalThis.ppixiv = { settings, message: { show: (message) => messages.push(message) } };
    t.mock.method(console, "log", () => { });
    let section = (name) => ({ type: "section", name });
    let data = () => settings.get("recent-tag-searches");

    // Create an empty group, then add to it.
    SavedSearchTags.add(null, { group: "g1" });
    assert.deepEqual(data(), ["a", "b", section("g1")]);
    SavedSearchTags.add("c", { group: "g1" });
    SavedSearchTags.add("a", { group: "g1" });
    assert.deepEqual(data(), ["b", section("g1"), "c", "a"]);
    assert.throws(() => SavedSearchTags.add(null));

    // Clearing recent searches doesn't delete saved ones, even if there aren't any recent searches.
    SavedSearchTags.deleteGroup(null);
    assert.deepEqual(data(), [section("g1"), "c", "a"]);
    SavedSearchTags.deleteGroup(null);
    assert.deepEqual(data(), [section("g1"), "c", "a"]);
    assert.deepEqual(messages, ["Recent searches cleared", "Recent searches cleared"]);

    SavedSearchTags.deleteGroup("g1");
    assert.deepEqual(data(), []);
});

test("filters of saved searches", (t) => {
    let settings = makeSettings({ "recent-tag-searches": ["a", { type: "section", name: "g1" }, "b", { type: "section", name: "g2" }] });
    globalThis.ppixiv = { settings, message: { show: () => { } } };
    t.mock.method(console, "log", () => { });
    let filters = { mode: "safe" };

    // Existing saved searches don't have any.
    assert.equal(SavedSearchTags.getFilters("b"), null);
    SavedSearchTags.setFilters("b", filters);
    assert.deepEqual(SavedSearchTags.getFilters("b"), filters);

    // They're kept when editing or moving a search.  Editing it to match a recent search replaces that one.
    SavedSearchTags.modifyTag("b", "a");
    assert.deepEqual(SavedSearchTags.getAllGroups(), new Map([[null, []], ["g1", ["a"]], ["g2", []]]));
    SavedSearchTags.modifyTag("a", "c");
    SavedSearchTags.move("c", 0);
    SavedSearchTags.move("c", 3);
    assert.deepEqual(SavedSearchTags.getFilters("c"), filters);
    assert.deepEqual(settings.get("saved-search-filters"), { c: filters });

    // Only saved searches have filters.  Saving a search again doesn't bring back its old filters.
    SavedSearchTags.remove("c");
    SavedSearchTags.add("c");
    assert.equal(SavedSearchTags.getFilters("c"), null);
    SavedSearchTags.add("c", { group: "g2" });
    assert.equal(SavedSearchTags.getFilters("c"), null);
    SavedSearchTags.add("a", { group: "g2", filters });
    assert.deepEqual(settings.get("saved-search-filters"), { a: filters });
    assert.equal(SavedSearchTags.getFilters("constructor"), null);

    // A recent search is added to the group it's supposed to be in, even if there are others after it.
    SavedSearchTags.add("d");
    SavedSearchTags.add("d", { group: "g1" });
    assert.equal(SavedSearchTags.groupNameForTag("d"), "g1");

    // New ones are added to the last group that's open.
    assert.equal(SavedSearchTags.getDefaultGroup(), "g2");
    settings.set("collapsed-tag-groups", ["g2"]);
    assert.equal(SavedSearchTags.getDefaultGroup(), "g1");
    settings.set("collapsed-tag-groups", ["g1", "g2"]);
    assert.equal(SavedSearchTags.getDefaultGroup(), "g2");
    settings.set("recent-tag-searches", ["a"]);
    assert.equal(SavedSearchTags.getDefaultGroup(), "Saved tags");
});
