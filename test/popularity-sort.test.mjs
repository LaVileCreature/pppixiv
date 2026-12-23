// Run with: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import PopularitySort, { getTierSearch, getTiersUnsupportedReason, hasExactTags, getRankValue, getRankLabel } from '../web/vview/sites/pixiv/data-sources/popularity-sort.js';

// Make a fake site.  searches is { tier: [[illustId, bookmarks], ...] }, with the regular search under "plain".
//
// Small searches are normally handled differently, so this is turned off by default with exactMaxPages.  Delays
// between pages and updates are turned off too.
function makeSite(searches, { mode="hybrid", config={}, popular=[], hidden=[], ...options }={})
{
    let counts = new Map(), requests = [], countRequests = [], counted = [], statuses = [], updates = [];
    for(let [id, count] of [...Object.values(searches).flat(), ...popular])
        counts.set(String(id), count);

    let toWork = ([id]) => ({ illustId: String(id), mediaId: `illust:${id}-0`, createDate: "2020-01-01", hidden: hidden.includes(id) });
    let site = { counts, requests, countRequests, counted, statuses, updates, beforeFetch: async() => { } };
    site.sort = new PopularitySort({
        mode,
        config: { tiers: [1000, 500, 100], exactMaxPages: 0, smallMaxPages: 0, updateInterval: 0, ...config },
        onStatus: (status) => statuses.push(status),
        sleep: async() => { },
        fetchPage: async({ tier, page, signal, retry }) => {
            requests.push(`${tier ?? "plain"}/${page}${retry? "/retry":""}`);
            let replacement = await site.beforeFetch({ tier, page, retry });
            signal?.throwIfAborted();
            if(replacement != null)
                return replacement;

            let all = searches[tier ?? "plain"] ?? [];
            return {
                works: all.slice((page-1)*60, page*60).map(toWork),
                lastPage: Math.max(1, Math.ceil(all.length / 60)),
                popularWorks: tier == null? popular.map(toWork):[],
            };
        },
        getCounts: async(works, { signal }) => {
            signal?.throwIfAborted();
            countRequests.push(works.length);
            counted.push(...works.map(({ illustId }) => Number(illustId)));
            return new Map(works.map(({ illustId }) => [illustId, counts.get(illustId) ?? null]));
        },
        ...options,
    });
    return site;
}

let range = (start, count, bookmarks) => Array.from({ length: count }, (_, i) => [start + i, bookmarks(i)]);
let ids = (works) => works.map(({ illustId }) => Number(illustId));

// Run the sort to the end, and return the results.  Updates are stored in site.updates.
async function readAll(site, options={})
{
    await site.sort.run({ onUpdate: (works, { finished }) => site.updates.push({ works, finished }), ...options });
    return site.sort.works;
}

function assertSorted(works)
{
    for(let i = 1; i < works.length; ++i)
        assert(works[i-1].bookmarkCount >= works[i].bookmarkCount, `not sorted at ${i}`);
}

test("tier searches", () => {
    assert.equal(getTierSearch("a or b ", 100), "a or b 100users入り");
    assert.equal(getTiersUnsupportedReason({ tags: "a", searchMode: "tag" }), null);
    assert.equal(getTiersUnsupportedReason({ tags: "a", searchMode: "tc" }), "title-search");
    assert.equal(getTiersUnsupportedReason({ tags: "a 500users入り", searchMode: "tag" }), "already-tiered");
    assert.equal(getTiersUnsupportedReason({ tags: "a -b", searchMode: "tag_full" }), null);
    assert.equal(getTiersUnsupportedReason({ tags: "origin", searchMode: "tag_full" }), null);
    assert.equal(getTiersUnsupportedReason({ tags: "a OR b", searchMode: "tag_full" }), "exact-groups");
    assert.equal(getTiersUnsupportedReason({ tags: "(a b)", searchMode: "tag_full" }), "exact-groups");
});

test("everything is sorted together, including the regular search", async() => {
    let site = makeSite({
        1000: [[1, 1100], [2, 9000]],
        500: [[3, 5000], [2, 9000]],
        100: [[4, 150]],
        plain: [[5, 99999], [4, 150]],
    });
    assert.deepEqual(ids(await readAll(site)), [5, 2, 3, 1, 4]);
    assert.equal(new Set(site.requests).size, site.requests.length, "a page was requested twice");
    assert.equal(new Set(site.counted).size, site.counted.length, "a work was counted twice");
    assert(site.sort.finished);
});

test("a work in a low tier with more bookmarks than higher tiers comes first", async() => {
    let site = makeSite({
        1000: range(1, 120, (i) => 1000 + (i*37) % 500),
        500: range(200, 400, (i) => i == 350? 50000:500 + (i*91) % 300),
    });
    let works = await readAll(site);
    assert.equal(works.length, 520);
    assert.equal(works[0].illustId, "550");
    assertSorted(works);
});

test("results are reported as they're counted, sorted every time", async() => {
    let site = makeSite({ 1000: range(1, 120, (i) => 1000 + i), 500: range(201, 120, (i) => 500 + i), plain: [[999, 5000]] });
    let works = await readAll(site);

    assert(site.updates.length >= 4, `only ${site.updates.length} updates`);
    for(let update of site.updates)
        assertSorted(update.works);

    // Results only grow, and a work counted later can go above ones that were already reported.
    for(let i = 1; i < site.updates.length; ++i)
        assert(site.updates[i].works.length >= site.updates[i-1].works.length);
    assert.notEqual(site.updates[0].works[0].illustId, "999");

    // Only the last update is finished, and it has everything.
    assert.deepEqual(site.updates.map(({ finished }) => finished), [...Array(site.updates.length-1).fill(false), true]);
    assert.deepEqual(ids(site.updates.at(-1).works), ids(works));
    assert.equal(works[0].illustId, "999");
});

test("updates are limited to updateInterval, and the first waits for a few works", async() => {
    let now = 0;
    let onCount = [];
    let site = makeSite({ 1000: range(1, 120, (i) => 1000 + i) }, {
        now: () => now,
        config: { updateInterval: 1500, firstUpdateItems: 12 },
        getCounts: async(works, { onCount: report }) => {
            for(let { illustId } of works)
            {
                report(illustId, 1000);
                onCount.push(site.updates.length);
                now += 100;
            }
            return new Map();
        },
    });
    await readAll(site);

    // The first update is after 12 works, then every 15 works (1500ms), then once at the end.
    assert.equal(onCount.indexOf(1), 11);
    assert.equal(site.updates[0].works.length, 12);
    assert.deepEqual(site.updates.slice(1, 3).map(({ works }) => works.length), [27, 42]);
    assert.equal(site.updates.at(-1).works.length, 120);
});

test("the tail is limited, and reports when there are no tiers", async() => {
    let site = makeSite({ plain: range(1, 600, (i) => i) }, { config: { tailMaxPages: 2, minBookmarks: 10 } });
    assert.equal((await readAll(site)).length, 110);
    assert.equal(site.statuses.filter(({ type }) => type == "no-tiers").length, 1);
});

test("no results at all", async() => {
    for(let config of [{ }, { tailMaxPages: 0 }])
    {
        let site = makeSite({ }, { config });
        assert.deepEqual(await readAll(site), []);
        assert.equal(site.updates.length, 1);
        assert(site.updates[0].finished);
    }
});

test("crawl mode only uses the regular search", async() => {
    let site = makeSite({ 1000: [[9999, 5000]], plain: range(1, 600, (i) => i) }, { mode: "crawl", popular: [[8888, 9999]], config: { crawlMaxPages: 7 } });
    let works = await readAll(site);
    assert.equal(works.length, 420);
    assertSorted(works);
    assert(site.requests.every((request) => request.startsWith("plain/")));
});

test("popular works from the regular search are included", async() => {
    let site = makeSite({
        1000: range(1, 60, () => 2000),
        500: range(101, 60, () => 600),
        100: range(201, 60, () => 150),
    }, { popular: [[901, 5000], [902, 700], [903, 20], [1, 2000]] });
    let works = ids(await readAll(site));
    assert.equal(works[0], 901);
    assert.equal(works.indexOf(902), 61);
    assert.equal(works.at(-1), 903);
    assert.equal(new Set(site.counted).size, site.counted.length, "a work was counted twice");
});

test("a work listed twice in popular works is only counted once", async() => {
    let site = makeSite({ 1000: [[1, 1000]] }, { popular: [[9, 5000], [9, 5000]] });
    assert.deepEqual(ids(await readAll(site)), [9, 1]);
    assert.deepEqual(site.counted, [9, 1]);
});

test("unknown counts are ranked by their tag, and tried again at the end", async() => {
    let site = makeSite({ 1000: [[1, 1200]], 500: [[2, 700], [3, 3000], [4, 5]] });
    site.counts.delete("2");
    site.counts.delete("1");
    let works = await readAll(site);
    assert.deepEqual(ids(works), [3, 1, 2, 4]);
    assert.equal(works[1].bookmarkCount, null);
    assert.deepEqual(site.counted.slice(-2).sort(), [1, 2]);

    // If they work the second time, they're sorted by their count.
    site = makeSite({ 1000: [[1, 1200]], 500: [[2, 700], [3, 3000], [4, 5]] });
    let missing = new Map(site.counts);
    site.counts.delete("2");
    site.counts.delete("1");
    site.sort._getCounts = async(works) => {
        let result = new Map(works.map(({ illustId }) => [illustId, site.counts.get(illustId) ?? null]));
        site.counts = missing;
        return result;
    };
    assert.deepEqual(ids(await readAll(site)), [3, 1, 2, 4]);
    assert.equal(site.sort.works[1].bookmarkCount, 1200);
});

test("works with unknown counts aren't hidden by a minimum", async() => {
    let site = makeSite({
        1000: [[1, 1500], [2, 1200]],
        500: [[3, 2000]],
        plain: [[4, 10], [5, 3000]],
    }, { config: { minBookmarks: 1000 } });
    site.counts.delete("2");
    site.counts.delete("3");
    assert.deepEqual(ids(await readAll(site)), [5, 1, 2, 3]);
    assert.equal(site.statuses.some(({ type }) => type == "gave-up"), false);
});

test("an interrupted run continues without losing or repeating anything", async() => {
    let searches = { 1000: range(1, 100, (i) => 1000 + i), 500: range(201, 100, (i) => 500 + i), plain: range(401, 30, (i) => i) };
    let expected = ids(await readAll(makeSite(searches)));

    let site = makeSite(searches);
    for(let stopAt of ["1000/2", "500/2"])
    {
        let abort = new AbortController();
        site.beforeFetch = async({ tier, page }) => {
            if(`${tier ?? "plain"}/${page}` == stopAt)
                abort.abort();
        };
        await assert.rejects(site.sort.run({ signal: abort.signal }));
        assert(!site.sort.finished);
    }

    // Stop in the middle of counting a page.
    let abort = new AbortController();
    site.beforeFetch = async() => { };
    let getCounts = site.sort._getCounts;
    site.sort._getCounts = async(works, options) => {
        options.onCount(works[0].illustId, site.counts.get(works[0].illustId));
        abort.abort();
        return await getCounts(works, { ...options, signal: abort.signal });
    };
    await assert.rejects(site.sort.run({ signal: abort.signal }));
    site.sort._getCounts = getCounts;

    assert.deepEqual(ids(await readAll(site)), expected);
    assert.equal(new Set(site.counted).size, site.counted.length, "a work was counted twice");
});

test("a failed search can be retried", async() => {
    let site = makeSite({ 1000: [[1, 1000]] });
    site.beforeFetch = async() => { throw new Error("failed"); };
    await assert.rejects(site.sort.run(), /failed/);
    site.beforeFetch = async() => { };
    assert.deepEqual(ids(await readAll(site)), [1]);
});

test("running again after finishing just reports the results", async() => {
    let site = makeSite({ 1000: [[1, 1000]] });
    await readAll(site);
    let requests = site.requests.length;
    site.updates.length = 0;
    assert.deepEqual(ids(await readAll(site)), [1]);
    assert.equal(site.requests.length, requests);
    assert.deepEqual(site.updates.map(({ finished }) => finished), [true]);
});

test("an empty page in the middle of a tier is retried", async() => {
    let empty = { works: [], lastPage: 1 };
    let searches = { 1000: range(1, 300, () => 1000) };

    // Page 3 works the second time.
    let site = makeSite(searches);
    site.beforeFetch = async({ tier, page, retry }) => tier == 1000 && page == 3 && !retry? empty:null;
    assert.equal((await readAll(site)).length, 300);

    // Page 3 never works, but the pages after it do.
    site = makeSite(searches);
    site.beforeFetch = async({ tier, page }) => tier == 1000 && page == 3? empty:null;
    assert.equal((await readAll(site)).length, 240);

    // Give up if everything is empty, instead of requesting every page.
    site = makeSite({ 1000: range(1, 6000, () => 1000) });
    site.beforeFetch = async({ tier, page }) => tier == 1000 && page >= 3? empty:null;
    assert.equal((await readAll(site)).length, 120);
    assert(site.requests.filter((request) => request.startsWith("1000/")).length <= 6);
});

test("lists can have any number of empty pages if we know where they end", async() => {
    // Deleted works are left out, so there can be nothing left on several pages in a row.
    let site = makeSite({ plain: range(1, 600, () => 1) }, { useTiers: false, loadWholeSearch: true, config: { maxEmptyPages: Infinity } });
    site.beforeFetch = async({ page }) => page >= 3 && page <= 6? { works: [], lastPage: 10 }:null;
    assert.equal((await readAll(site)).length, 360);
});

test("minimum bookmarks", async() => {
    let site = makeSite({
        1000: [[1, 1500]],
        500: [[2, 700], [3, 2000]],
        100: [[4, 5000]],
        plain: [[5, 999], [6, 1000]],
    }, { config: { minBookmarks: 1000 }, popular: [[7, 900], [8, 1200]] });
    assert.deepEqual(ids(await readAll(site)), [3, 1, 8, 6]);
    assert(!site.requests.some((request) => request.startsWith("100/")));
});

test("hidden works aren't counted or returned", async() => {
    let site = makeSite({ 1000: [[1, 1000], [2, 1100]], 500: [[3, 500]], plain: [[2, 1100], [4, 5]] },
        { hidden: [2, 3, 9], popular: [[9, 5000]] });
    assert.deepEqual(ids(await readAll(site)), [1, 4]);
    assert.deepEqual(site.counted, [1, 4]);

    // If the only tagged works are hidden, don't say that there aren't any.
    site = makeSite({ 1000: [[1, 1000]], plain: [[4, 5]] }, { hidden: [1] });
    assert.deepEqual(ids(await readAll(site)), [4]);
    assert(!site.statuses.some(({ type }) => type == "no-tiers"));
});

test("pages that only have works from other searches aren't the end", async() => {
    let site = makeSite({ 1000: range(1, 600, () => 1000) });
    let filterPages = (pages) => site.beforeFetch = async({ tier, page }) =>
        tier == 1000 && pages(page)? { works: [], lastPage: 10, isEmpty: false }:null;

    filterPages((page) => page >= 2 && page <= 6);
    assert.equal((await readAll(site)).length, 300);
    assert(!site.requests.some((request) => request.endsWith("/retry")));

    // Don't load the whole search if we never find anything.
    site = makeSite({ 1000: range(1, 6000, () => 1000) }, { config: { maxHiddenPages: 5 } });
    filterPages(() => true);
    assert.equal((await readAll(site)).length, 0);
    assert.equal(site.requests.filter((request) => request.startsWith("1000/")).length, 5);
    assert(site.sort.finished);
    assert(!site.sort.foundAnyWorks);

    // This is for all tiers together, so having more tiers doesn't load many more pages.
    let works = range(1, 6000, () => 1000);
    site = makeSite({ 1000: works, 500: works, 100: works }, { config: { maxHiddenPages: 5 } });
    site.beforeFetch = async({ tier }) => tier != null? { works: [], lastPage: 100, isEmpty: false }:null;
    await readAll(site);
    assert.equal(site.requests.filter((request) => !request.startsWith("plain/")).length, 7);
});

test("searching stops if everything is hidden", async() => {
    let site = makeSite({ 1000: range(1, 6000, () => 1000) }, { hidden: range(1, 6000, () => 0).map(([id]) => id) });
    assert.deepEqual(await readAll(site), []);
    assert(site.requests.length < 30, `${site.requests.length} requests`);
    assert.equal(site.statuses.filter(({ type }) => type == "gave-up").length, 1);
    assert(site.sort.finished);
});

test("very small searches are completely sorted without tiers", async() => {
    for(let mode of ["hybrid", "crawl"])
    {
        let site = makeSite({ 1000: [[5000, 1000]], plain: range(1, 100, (i) => (i * 37) % 100) }, { mode, config: { exactMaxPages: 2 } });
        let works = await readAll(site);
        assert.equal(works.length, 100);
        assertSorted(works);
        assert(!site.requests.some((request) => request.startsWith("1000/")) || mode == "hybrid");
        assert(!site.statuses.some(({ type }) => type == "no-tiers"));
    }
});

test("small searches are completely covered, and large ones aren't", async() => {
    let config = { exactMaxPages: 2, smallMaxPages: 10, tailMaxPages: 5 };
    let site = makeSite({ 1000: [[1, 1000]], plain: range(1, 540, (i) => i) }, { config });
    assert.equal((await readAll(site)).length, 540);

    site = makeSite({ 1000: [[9999, 1000]], plain: range(1, 660, (i) => i) }, { config });
    assert.equal((await readAll(site)).length, 301);
});

test("crawling reports how far back it went once it's finished", async() => {
    let site = makeSite({ plain: range(1, 600, (i) => i) }, { mode: "crawl", config: { crawlMaxPages: 7 } });
    await readAll(site);
    assert.deepEqual(site.statuses.filter(({ type }) => type == "coverage"), [{ type: "coverage", oldestDate: "2020-01-01" }]);

    // If we've seen everything, there's nothing to report.
    site = makeSite({ plain: range(1, 100, (i) => i) }, { mode: "crawl" });
    await readAll(site);
    assert(!site.statuses.some(({ type }) => type == "coverage"));
});

test("the whole search can be loaded without tiers", async() => {
    let site = makeSite({ plain: range(1, 900, (i) => i) }, { useTiers: false, loadWholeSearch: true });
    let works = await readAll(site);
    assert.equal(works.length, 900);
    assertSorted(works);
    assert.deepEqual(site.statuses.filter(({ type }) => type != "searching" && type != "counting"), []);
});

test("while counts are paused, the first results are shown, then we wait instead of searching for more", async() => {
    let now = 0, sleeps = [];
    let pausedUntil = 60000;
    let site = makeSite({ 1000: range(1, 120, (i) => 1000 + i), 500: range(201, 60, (i) => 500 + i) }, {
        now: () => now,
        sleep: async(ms) => { sleeps.push(ms); now += ms; },
        getCountsPausedUntil: () => now < pausedUntil? pausedUntil:null,
        config: { probeTiers: 1 },
    });

    // Counts aren't available while paused.
    site.sort._getCounts = async(works) => new Map(works.map(({ illustId }) => [illustId, now < pausedUntil? null:site.counts.get(illustId)]));

    let searchedWhilePaused = [];
    site.beforeFetch = async({ tier, page }) => {
        if(now < pausedUntil)
            searchedWhilePaused.push(`${tier ?? "plain"}/${page}`);
    };

    let works = await readAll(site);
    assert.deepEqual(searchedWhilePaused.sort(), ["1000/1", "plain/1"]);
    assert.deepEqual(sleeps, [60000]);
    assert.deepEqual(site.statuses.filter(({ type }) => type == "paused"), [{ type: "paused", until: 60000 }]);

    // The first page was shown ranked by its tag, and counted once counts continued.
    let whilePaused = site.updates.filter(({ works }) => works.every(({ bookmarkCount }) => bookmarkCount == null));
    assert.equal(whilePaused.at(-1).works.length, 60);
    assert(whilePaused.at(-1).works.every(({ tier }) => tier == 1000));
    assert.equal(works.length, 180);
    assert(works.every(({ bookmarkCount }) => bookmarkCount != null));
    assertSorted(works);
});

test("exact tags", () => {
    assert(hasExactTags(["初音ミク", "VOCALOID", "1000users入り"], "初音ミク vocaloid"));
    assert(hasExactTags(["Ａ"], " a　-b "));
    assert(!hasExactTags(["初音ミクV3"], "初音ミク"));
    assert(!hasExactTags(["a"], "a b"));
});

test("ranking by bookmarks per day and per view", async() => {
    let now = Date.parse("2026-12-15T00:00:00Z");
    let daysAgo = (days) => new Date(now - days * 24*60*60*1000).toISOString();

    // New works are treated as if they're a day old.
    assert.equal(getRankValue({ bookmarkCount: 50, createDate: daysAgo(0.01) }, { rank: "day", now }), 50);
    assert.equal(getRankValue({ bookmarkCount: 1000, createDate: daysAgo(100) }, { rank: "day", now }), 10);
    assert.equal(getRankValue({ bookmarkCount: 5, createDate: "invalid" }, { rank: "day", now }), 5);
    assert.equal(getRankValue({ bookmarkCount: null, tier: 100, createDate: daysAgo(10) }, { rank: "day", now }), 10);

    // A few bookmarks from a few views isn't better than many bookmarks from many views.
    let small = { bookmarkCount: 5, viewCount: 10 }, large = { bookmarkCount: 5000, viewCount: 25000 };
    assert(getRankValue(small, { rank: "view" }) < getRankValue(large, { rank: "view" }));

    assert.equal(getRankLabel(large, { rank: "view" }), "20.0%");
    assert.equal(getRankLabel({ bookmarkCount: 25, createDate: daysAgo(10) }, { rank: "day", now }), "2.5/day");
    assert.equal(getRankLabel({ bookmarkCount: null }, { rank: "day", now }), null);

    let views = { 1: 100000, 2: 5000, 3: null };
    let options = { rank: "view", getViewCount: (illustId) => views[illustId] };
    let site = makeSite({ 1000: [[1, 5000], [2, 1500], [3, 9000]], plain: [] }, options);
    let works = await readAll(site);
    assert.deepEqual(ids(works), [2, 1, 3]);
    assert.equal(works[0].viewCount, 5000);
});
