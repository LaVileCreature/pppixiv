// Run with: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import './lib/browser.mjs';
let { matchIndex, createIndexedWork, getPixivDay, isUpdateDue } = await import('../web/vview/misc/popularity-index.js');
let { default: PopularityIndexer, getIndexTiers, createIndexProgress, createUpdateProgress } = await import('../web/vview/misc/popularity-indexer.js');
let { default: PopularitySort } = await import('../web/vview/sites/pixiv/data-sources/popularity-sort.js');

const day = 24*60*60*1000;

let makeIndex = (options={}) => ({ id: "1", tags: "", start: null, end: null, minBookmarks: 100, everyWork: false, state: "running", ...options });

let makeWork = (options={}) => ({
    illustId: "1", userId: "1", tags: ["初音ミク", "VOCALOID"], createDate: "2026-06-10T12:00:00+09:00",
    width: 1000, height: 1000, illustType: 0, xRestrict: 0, aiType: 1, bookmarked: false, tier: 100,
    bookmarkCount: 100, viewCount: 1000, fetchedAt: 0, ...options,
});

// Match a search against an index.  Return null if it can't be used, or whether each work matches.
function match(index, query, works=[makeWork()])
{
    let params = new URLSearchParams(query);
    let result = matchIndex(makeIndex(index), { tags: params.get("q") ?? "", params });
    return result && { complete: result.complete, works: works.map((work) => result.matches(work)) };
}

test("an index is used for searches with the same or more tags", () => {
    assert.deepEqual(match({ tags: "初音ミク" }, "q=初音ミク"), { complete: true, works: [true] });
    assert.deepEqual(match({ tags: "Miku  ABC" }, "q=miku　abc"), { complete: true, works: [true] });
    assert.deepEqual(match({ tags: "初音ミク" }, "q=初音ミク vocaloid"), { complete: false, works: [true] });
    assert.deepEqual(match({ tags: "初音ミク" }, "q=初音ミク 鏡音リン"), { complete: false, works: [false] });
    assert.deepEqual(match({ tags: "" }, "q=ミク"), { complete: false, works: [true] });
    assert.deepEqual(match({ tags: "" }, ""), { complete: true, works: [true] });

    // The index has less than the search is looking for.
    assert.equal(match({ tags: "初音ミク VOCALOID" }, "q=初音ミク"), null);
    assert.equal(match({ tags: "初音ミク" }, ""), null);
    assert.equal(match({ tags: "初音ミク -VOCALOID" }, "q=初音ミク"), null);
});

test("excluded tags and groups", () => {
    assert.deepEqual(match({ tags: "" }, "q=初音ミク -VOCALOID"), { complete: false, works: [false] });
    assert.deepEqual(match({ tags: "" }, "q=初音ミク -鏡音リン"), { complete: false, works: [true] });
    assert.deepEqual(match({ tags: "a or b" }, "q=a or b"), { complete: true, works: [true] });
    assert.equal(match({ tags: "" }, "q=a or b"), null);
    assert.equal(match({ tags: "a or b" }, "q=a or b c"), null);
});

test("exact searches check the index's tags too", () => {
    assert.deepEqual(match({ tags: "ミク" }, "q=ミク&s_mode=tag_full"), { complete: true, works: [false] });
    assert.deepEqual(match({ tags: "ミク" }, "q=初音ミク&s_mode=tag_full"), null);
    assert.deepEqual(match({ tags: "" }, "q=初音ミク&s_mode=tag_full"), { complete: false, works: [true] });

    // Titles and captions also find works that aren't in the index.
    assert.deepEqual(match({ tags: "初音ミク" }, "q=初音ミク&s_mode=tag_tc"), { complete: false, works: [true] });
    assert.equal(match({ tags: "初音ミク" }, "q=初音ミク&s_mode=tc"), null);
});

test("dates use days in Japan, and include both days", () => {
    let works = ["2026-06-09T23:59:59+09:00", "2026-06-10T00:00:00+09:00", "2026-06-11T23:59:59+09:00", "2026-06-12T00:00:00+09:00"]
        .map((createDate) => makeWork({ createDate }));
    assert.deepEqual(match({}, "scd=2026-06-10&ecd=2026-06-11", works), { complete: true, works: [false, true, true, false] });
    assert.equal(getPixivDay("2026-06-10T16:00:00Z"), "2026-06-11");

    let index = { start: "2026-06-01", end: "2026-06-30" };
    assert.equal(match(index, "scd=2026-06-01&ecd=2026-06-30").complete, true);
    assert.equal(match(index, "scd=2026-06-01").complete, false);
    assert.equal(match(index, "").complete, false);
    assert.equal(match(index, "scd=2026-07-01&ecd=2026-07-30"), null);
    assert.equal(match({ start: "2026-06-01" }, "scd=2026-06-10&ecd=2030-01-01").complete, true);
});

test("other filters", () => {
    let check = (query, options) => match({}, query, [makeWork(options)])?.works[0];
    assert.equal(check("type=manga", { illustType: 1 }), true);
    assert.equal(check("type=manga"), false);
    assert.equal(check("type=illust_ugoira", { illustType: 2 }), true);
    assert.equal(check("type=ugoira"), false);
    assert.equal(check("mode=safe", { xRestrict: 1 }), false);
    assert.equal(check("mode=r18", { xRestrict: 2 }), true);
    assert.equal(check("ai_type=1", { aiType: 2 }), false);
    assert.equal(check("wlt=1000&hlt=1000&wgt=2999&hgt=2999"), true);
    assert.equal(check("wlt=3000"), false);
    assert.equal(check("ratio=0.5", { width: 1500 }), true);
    assert.equal(check("ratio=0.5", { width: 1499 }), false);
    assert.equal(check("ratio=-0.5", { height: 1500 }), true);
    assert.equal(check("ratio=0"), true);
    assert.equal(check("blt=1000&order=date_d&type=artwork"), true);

    // If we don't know a filter, don't use the index.
    assert.equal(match({}, "wib=1"), null);
    assert.equal(match({}, "type=unknown"), null);
});

// Make a fake site with works by tier: { tier: [[illustId, daysAgo, bookmarks], ...] }, newest first.  Tier is
// "null" for the regular search.  maxPages is the site's page limit.
function makeSite(searches, { index={}, maxPages=1000, progress=null, works=new Map(), startTime=Date.parse("2026-12-01T00:00:00+09:00"), ...options }={})
{
    index = makeIndex(index);
    let site = {
        time: startTime, requests: [], counted: [], saves: 0, counts: new Map(), works, index,
        progress: progress ?? createIndexProgress(index), beforeFetch: async() => { }, beforeCount: async() => { },
        beforeSave: async() => { }, savedWorks: new Set(),
    };
    let getDate = (daysAgo) => new Date(startTime - daysAgo*day).toISOString();
    for(let [id, , count] of Object.values(searches).flat())
        site.counts.set(String(id), count);

    site.indexer = new PopularityIndexer({
        index, progress: site.progress, works,
        now: () => site.time,
        sleep: async(ms, { signal }={}) => { signal?.throwIfAborted(); site.time += ms; },
        fetchPage: async({ tier, page, start, end, signal, retry }) => {
            site.requests.push(`${tier}/${page}${end? `/${end}`:""}${retry? "/retry":""}`);
            let replacement = await site.beforeFetch({ tier, page, retry });
            signal?.throwIfAborted();
            if(replacement != null)
                return replacement;

            let all = (searches[tier] ?? []).filter(([, daysAgo]) => end == null || getPixivDay(getDate(daysAgo)) <= end);
            return {
                works: all.slice((page-1)*60, page*60).map(([id, daysAgo]) =>
                    createIndexedWork({ id, userId: 1, tags: [], createDate: getDate(daysAgo) }, { tier })),
                lastPage: Math.min(Math.max(1, Math.ceil(all.length / 60)), maxPages),
                total: all.length,
            };
        },
        getCounts: async(works, { signal, onCount }) => {
            await site.beforeCount(works);
            signal?.throwIfAborted();
            site.counted.push(...works.map(({ illustId }) => Number(illustId)));
            return new Map(works.map(({ illustId }) => [illustId, site.counts.get(illustId) ?? null]));
        },
        save: async({ works, progress }) => {
            await site.beforeSave();
            for(let { illustId } of works)
                site.savedWorks.add(illustId);

            // Make sure everything can be stored.
            site.saved = structuredClone(progress);
            site.saves++;
        },
        config: { tiers: [1000, 500, 100, 50] },
        ...options,
    });
    return site;
}

let range = (start, count, daysAgo, bookmarks) => Array.from({ length: count }, (_, i) => [start + i, daysAgo(i), bookmarks]);
let indexConfig = { tiers: [1000, 500, 100, 50] };

test("tiers for an index", () => {
    assert.deepEqual(getIndexTiers(makeIndex({ minBookmarks: 1000 }), indexConfig), [1000, 500]);
    assert.deepEqual(getIndexTiers(makeIndex({ minBookmarks: 50 }), indexConfig), [1000, 500, 100, 50]);
    assert.deepEqual(getIndexTiers(makeIndex({ everyWork: true }), indexConfig), [null]);
});

// createIndexProgress uses the default tiers, so only use ones that exist.
let sourcesFor = (...tiers) => ({
    ...createIndexProgress(makeIndex()),
    sources: tiers.map((tier) => ({ tier, total: null, seen: 0, finished: false, startedAt: null, checkedAt: null })),
});

test("everything is found, counted once and saved", async() => {
    let site = makeSite({ 1000: range(1, 130, (i) => i, 1500), 500: [[5, 4, 1500], ...range(200, 10, (i) => i, 600)] }, { progress: sourcesFor(1000, 500) });
    let statuses = [];
    site.indexer._onStatus = () => statuses.push(site.indexer.getStatus());
    await site.indexer.run();

    assert.equal(site.works.size, 140);
    assert.equal(site.counted.length, 140);
    assert.equal(site.works.get("5").bookmarkCount, 1500);
    assert.equal(site.works.get("5").tier, 1000);
    assert.equal(site.saved.workCount, 140);
    assert.equal(site.saved.finishedAt, site.time);
    assert.ok(site.saved.sources.every(({ finished, checkedAt }) => finished && checkedAt != null));

    // Progress never goes backwards or past the end.
    let seen = statuses.filter(({ total, recounting }) => total != null && !recounting).map(({ seen }) => seen);
    assert.deepEqual(seen, [...seen].sort((lhs, rhs) => lhs - rhs));
    assert.equal(seen.at(-1), 141);
    assert.ok(statuses.every(({ total, recounting }) => total == null || recounting || total == 141));
});

test("search pages are paced", async() => {
    let site = makeSite({ 1000: range(1, 180, (i) => i, 1500) }, { progress: sourcesFor(1000) });
    let startTime = site.time;
    await site.indexer.run();
    assert.equal(site.requests.length, 4);
    assert.ok(site.time - startTime >= 3000);
});

test("searches with too many pages continue from the last date", async() => {
    // 300 works at 10 per day, with a limit of 2 pages.
    let site = makeSite({ 1000: range(1, 300, (i) => i / 10, 1500) }, { progress: sourcesFor(1000), maxPages: 2 });
    await site.indexer.run();
    assert.equal(site.works.size, 300);
    assert.equal(site.counted.length, 300);
    assert.ok(site.requests.some((request) => /1000\/1\/2026-/.test(request)));

    // If a single day has more than the limit, don't get stuck.
    site = makeSite({ 1000: range(1, 300, (i) => i / 1000, 1500) }, { progress: sourcesFor(1000), maxPages: 2 });
    await site.indexer.run();
    assert.ok(site.works.size >= 120);
    assert.ok(site.requests.length < 10);
});

test("an interrupted index continues where it was", async() => {
    let searches = { 1000: range(1, 200, (i) => i, 1500) };
    let site = makeSite(searches, { progress: sourcesFor(1000) });
    let abort = new AbortController();
    site.beforeFetch = async({ page }) => { if(page == 3) abort.abort(); };
    await assert.rejects(site.indexer.run({ signal: abort.signal }));
    assert.equal(site.works.size, 120);
    assert.equal(site.saved.finishedAt, null);

    // Continue with only what was saved, like another tab would.
    let next = makeSite(searches, { progress: site.saved, works: site.works });
    await next.indexer.run();
    assert.deepEqual(next.requests, ["1000/3", "1000/4"]);
    assert.equal(next.works.size, 200);
    assert.equal(next.counted.length, 80);
});

test("works that couldn't be saved are saved later", async() => {
    let site = makeSite({ 1000: range(1, 300, (i) => i, 1500) }, { progress: sourcesFor(1000) });
    let saves = 0;
    let failWhen = (fails) => site.beforeSave = async() => { if(fails(++saves)) throw new Error("Full"); };
    failWhen((count) => count == 2);
    await assert.rejects(site.indexer.run(), /Full/);
    assert.equal(site.savedWorks.size, 60);

    // Don't look for more until there's space again.
    failWhen(() => true);
    let position = JSON.stringify(site.progress);
    let requestCount = site.requests.length;
    await assert.rejects(site.indexer.run(), /Full/);
    assert.equal(JSON.stringify(site.progress), position);
    assert.equal(site.requests.length, requestCount);

    failWhen(() => false);
    await site.indexer.run();
    assert.equal(site.savedWorks.size, 300);
    assert.deepEqual(site.requests.slice(requestCount), ["1000/3", "1000/4", "1000/5"]);
});

test("if counts are paused, wait and count the works that were missed", async() => {
    let pausedUntil = null;
    let site = makeSite({ 1000: range(1, 60, (i) => i, 1500) }, {
        progress: sourcesFor(1000),
        getCountsPausedUntil: () => pausedUntil > site.time? pausedUntil:null,
    });
    let real = new Map(site.counts), waits = [];
    site.counts.clear();
    site.beforeCount = async() => {
        if(pausedUntil == null)
            pausedUntil = site.time + 60*1000;
        else
            site.counts = real;
    };
    site.indexer._onStatus = () => waits.push(site.indexer.getStatus().pausedUntil);
    let startTime = site.time;
    await site.indexer.run();
    assert.ok(site.time - startTime >= 60*1000);
    assert.ok(waits.includes(pausedUntil));
    assert.ok([...site.works.values()].every(({ bookmarkCount }) => bookmarkCount == 1500));
    assert.deepEqual(site.requests, ["1000/1", "1000/1"]);
});

test("works that can't be counted are tried once more, and don't stop anything", async() => {
    let site = makeSite({ 1000: [[1, 1, 1500], [2, 2, null]] }, { progress: sourcesFor(1000) });
    await site.indexer.run();
    assert.deepEqual(site.counted, [1, 2, 2]);
    assert.equal(site.works.get("2").bookmarkCount, null);
    assert.notEqual(site.saved.finishedAt, null);
});

test("an empty page in the middle is tried again", async() => {
    let site = makeSite({ 1000: range(1, 150, (i) => i, 1500) }, { progress: sourcesFor(1000) });
    site.beforeFetch = async({ page, retry }) => page == 2 && !retry? { works: [], lastPage: 3, total: 150 }:null;
    await site.indexer.run();
    assert.equal(site.works.size, 150);
    assert.ok(site.requests.includes("1000/2/retry"));
});

test("updating only looks for new works, and counts old counts again", async() => {
    // Works from the last 600 days, one per day.
    let old = range(1000, 600, (i) => i, 1500);
    let site = makeSite({ 1000: old }, { progress: sourcesFor(1000) });
    await site.indexer.run();
    assert.equal(site.works.size, 600);

    // 10 days later, there are two new works.
    let searches = { 1000: [[1, -9, 50], [2, -8, 60], ...old] };
    let next = makeSite(searches, { progress: createUpdateProgress(site.saved), works: site.works });
    next.time = site.time + 10*day;
    await next.indexer.run();
    assert.deepEqual(next.requests, ["1000/1"]);
    assert.equal(next.works.size, 602);
    assert.equal(next.saved.updating, false);
    assert.equal(next.saved.finishedAt, next.time);

    // Counts are 10 days old, so works up to about 100 days old are counted again.
    let recounted = next.counted.filter((id) => id >= 1000).map((id) => id - 1000);
    assert.ok(Math.max(...recounted) >= 85 && Math.max(...recounted) <= 100, String(Math.max(...recounted)));
    assert.equal(recounted.length, new Set(recounted).size);
});

test("counts remember when they were requested", async() => {
    let site = makeSite({ 1000: range(1, 2, (i) => i, 1500) }, {
        progress: sourcesFor(1000),
        getFetchedAt: (illustId) => illustId == "1"? 1234:null,
    });
    await site.indexer.run();
    assert.equal(site.works.get("1").fetchedAt, 1234);
    assert.ok(site.works.get("2").fetchedAt > 1234);
});

// Run PopularitySort with works from an index.
async function sortWithIndex({ known, sources, searches, ...options })
{
    let requests = [], counted = [], updates = [];
    let sort = new PopularitySort({
        mode: "hybrid",
        config: { tiers: [1000, 500, 100], exactMaxPages: 0, smallMaxPages: 0, updateInterval: 0, tailMaxPages: 1 },
        sleep: async() => { },
        getKnownWorks: async() => ({ works: known, sources: new Map(sources) }),
        fetchPage: async({ tier, page }) => {
            requests.push(`${tier}/${page}`);
            let all = searches[tier] ?? [];
            return {
                works: all.slice((page-1)*60, page*60).map(([id, createDate]) => ({ illustId: String(id), mediaId: `illust:${id}-0`, createDate })),
                lastPage: Math.max(1, Math.ceil(all.length / 60)),
            };
        },
        getCounts: async(works) => {
            counted.push(...works.map(({ illustId }) => Number(illustId)));
            return new Map(works.map(({ illustId }) => [illustId, 10000 - Number(illustId)]));
        },
        ...options,
    });
    await sort.run({ onUpdate: (works, { finished }) => updates.push({ ids: works.map(({ illustId }) => Number(illustId)), finished, requests: requests.length }) });
    return { sort, requests, counted, updates };
}

let makeKnown = (id, bookmarkCount, options={}) => ({ illustId: String(id), mediaId: `illust:${id}-0`, createDate: "2026-01-01", tier: 1000, bookmarkCount, viewCount: 1, expired: false, ...options });

test("works from an index are shown before anything is requested", async() => {
    let { updates, requests, counted } = await sortWithIndex({
        known: [makeKnown(1, 500), makeKnown(2, 700)],
        sources: [[1000, { knownUntil: 0, skip: true }], [500, { knownUntil: 0, skip: true }], [100, { knownUntil: 0, skip: true }]],
        searches: { null: [[1, "2026-01-01"], [3, "2026-01-01"]] },
    });
    assert.deepEqual(updates[0], { ids: [2, 1], finished: false, requests: 0 });
    assert.deepEqual(updates.at(-1).ids, [3, 2, 1]);
    assert.ok(updates.at(-1).finished);
    assert.deepEqual(counted, [3]);
    assert.ok(requests.every((request) => request.startsWith("null/")));
});

test("if an index is older, only newer works are searched for", async() => {
    let old = Array.from({ length: 180 }, (_, i) => [100 + i, "2026-01-01"]);
    let { requests, counted } = await sortWithIndex({
        known: old.map(([id]) => makeKnown(id, 1000)),
        sources: [[1000, { knownUntil: Date.parse("2026-02-01"), skip: false }]],
        searches: { 1000: [[1, "2026-03-01"], ...old], 500: old },
    });

    // 500 isn't in the index, so all of it is searched, but works are only counted once.
    assert.deepEqual(requests.filter((request) => request.startsWith("1000/")), ["1000/1"]);
    assert.equal(requests.filter((request) => request.startsWith("500/")).length, 3);
    assert.deepEqual(counted, [1]);
});

test("old counts near the top are updated, and kept if that fails", async() => {
    let requested = [];
    let { sort } = await sortWithIndex({
        known: [makeKnown(1, 500, { expired: true }), makeKnown(2, 700), makeKnown(3, 900, { expired: true })],
        sources: [], searches: { },
        getCounts: async(works) => {
            requested.push(...works.map(({ illustId }) => illustId));
            return new Map([["1", 800], ["3", null]]);
        },
    });
    assert.deepEqual(requested.slice(0, 2), ["3", "1"]);
    assert.deepEqual(sort.works.map(({ illustId, bookmarkCount }) => [illustId, bookmarkCount]), [["3", 900], ["1", 800], ["2", 700]]);
});

test("an index of every work replaces tiers", async() => {
    let { requests } = await sortWithIndex({
        known: [makeKnown(1, 500)], sources: [[null, { knownUntil: Date.parse("2026-02-01"), skip: false }]],
        searches: { null: [[2, "2026-03-01"], [1, "2026-01-01"]], 1000: [[1, "2026-01-01"]] },
        useTiers: false,
    });
    assert.deepEqual(requests, ["null/1"]);
});

test("without any tags, only tiers are searched", async() => {
    let { requests, sort } = await sortWithIndex({ known: [], sources: [], searches: { 1000: [[1, "2026-01-01"]] }, useRegularSearch: false });
    assert.ok(requests.every((request) => !request.startsWith("null/")));
    assert.equal(sort.works.length, 1);
});

test("when indexes are updated automatically", () => {
    let now = Date.parse("2026-12-23T12:00:00Z"), hour = day/24;
    let isDue = (index, finishedAt) => isUpdateDue(makeIndex({ state: "finished", error: null, ...index }), { finishedAt }, { now });

    // Old indexes don't have this.
    assert.equal(isDue({ }, now - 100*day), false);
    assert.equal(isDue({ autoUpdate: null }, now - 100*day), false);

    assert.equal(isDue({ autoUpdate: "daily" }, now - 12*hour), false);
    assert.equal(isDue({ autoUpdate: "daily" }, now - 23*hour), true);
    assert.equal(isDue({ autoUpdate: "weekly" }, now - 6*day), false);
    assert.equal(isDue({ autoUpdate: "weekly" }, now - 7*day), true);

    // Don't update while it's being created or updated, or if the user paused it.
    assert.equal(isDue({ autoUpdate: "daily", state: "running" }, null), false);
    assert.equal(isDue({ autoUpdate: "daily", state: "running" }, now - 2*day), false);
    assert.equal(isDue({ autoUpdate: "daily", state: "paused" }, now - 2*day), false);

    // If an update failed, wait before trying again.
    let failed = { autoUpdate: "daily", state: "paused", error: "HTTP 500" };
    assert.equal(isDue({ ...failed, autoUpdateStartedAt: now - 2*hour }, now - 2*day), false);
    assert.equal(isDue({ ...failed, autoUpdateStartedAt: now - 21*hour }, now - 2*day), true);
});
