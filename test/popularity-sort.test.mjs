// Run with: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import PopularitySort, { getTierSearch, getTiersUnsupportedReason, hasExactTags, getRankValue, getRankLabel } from '../web/vview/sites/pixiv/data-sources/popularity-sort.js';

// Make a fake site.  searches is { tier: [[illustId, bookmarks], ...] }, with the regular search under "plain".
//
// Small searches and the first block are normally handled differently, so this is turned off by default with
// exactMaxPages and limitFirstBlocks.
function makeSite(searches, { mode="hybrid", config={}, popular=[], hidden=[], ...options }={})
{
    let counts = new Map(), requests = [], countRequests = [], statuses = [];
    for(let [id, count] of [...Object.values(searches).flat(), ...popular])
        counts.set(String(id), count);

    let toWork = ([id]) => ({ illustId: String(id), mediaId: `illust:${id}-0`, createDate: "2020-01-01", hidden: hidden.includes(id) });
    let site = { counts, requests, countRequests, statuses, beforeFetch: async() => { } };
    site.sort = new PopularitySort({
        mode,
        config: { tiers: [1000, 500, 100], exactMaxPages: 0, smallMaxPages: 0, limitFirstBlocks: false, ...config },
        onStatus: (status) => statuses.push(status),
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
            return new Map(works.map(({ illustId }) => [illustId, counts.get(illustId) ?? null]));
        },
        ...options,
    });
    return site;
}

let range = (start, count, bookmarks) => Array.from({ length: count }, (_, i) => [start + i, bookmarks(i)]);
let ids = (block) => block.map(({ illustId }) => Number(illustId));

async function readAll(sort)
{
    let blocks = [];
    for(let block; (block = await sort.nextBlock()) != null; )
        blocks.push(block);
    return blocks;
}

function assertSorted(block)
{
    for(let i = 1; i < block.length; ++i)
        assert(block[i-1].bookmarkCount >= block[i].bookmarkCount);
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

test("small tiers are merged into one sorted block, and the regular search isn't", async() => {
    let site = makeSite({
        1000: [[1, 1100], [2, 9000]],
        500: [[3, 5000], [2, 9000]],
        100: [[4, 150]],
        plain: [[5, 99999], [4, 150]],
    });
    let blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map(ids), [[2, 3, 1, 4], [5]]);
    assert.equal(await site.sort.nextBlock(), null);
    assert.equal(new Set(site.requests).size, site.requests.length, "a page was requested twice");
});

test("large tiers are split into sorted blocks without duplicates", async() => {
    let site = makeSite({
        1000: range(1, 120, (i) => 1000 + (i*37) % 500),
        500: range(100, 400, (i) => 500 + (i*91) % 300),
    });
    let blocks = await readAll(site.sort);
    // All of the first tier, then two pages at a time.  20 works in the second tier were in the first.
    // 400 works is 7 pages.
    assert.deepEqual(blocks.map((block) => block.length), [120, 99, 120, 120, 40]);
    blocks.forEach(assertSorted);
    let all = blocks.flatMap(ids);
    assert.equal(new Set(all).size, all.length);
});

test("pages aren't loaded until they're needed", async() => {
    let site = makeSite({ 1000: range(1, 600, () => 1000) });
    await site.sort.nextBlock();
    assert.deepEqual(site.requests.sort(), ["100/1", "1000/1", "1000/2", "500/1", "plain/1"]);
});

test("the tail is limited, and reports when there are no tiers", async() => {
    let site = makeSite({ plain: range(1, 600, (i) => i) }, { config: { tailMaxPages: 2, minBookmarks: 10 } });
    let blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map((block) => block.length), [110]);
    assert.equal(site.statuses.filter(({ type }) => type == "no-tiers").length, 1);
});

test("a tier with only duplicates doesn't end the results or mix with other blocks", async() => {
    let site = makeSite({ 1000: range(1, 60, () => 1000), 500: range(1, 50, () => 1000), 100: range(101, 30, (i) => i) },
        { config: { exactMinTier: 500 } });
    let blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map((block) => block.length), [60, 30]);
    assert.equal(blocks[1][0].illustId, "101");
});

test("no results at all", async() => {
    assert.deepEqual(await readAll(makeSite({ }).sort), []);
    assert.deepEqual(await readAll(makeSite({ }, { config: { tailMaxPages: 0 } }).sort), []);
});

test("crawl mode only uses the regular search", async() => {
    let site = makeSite({ 1000: [[9999, 5000]], plain: range(1, 600, (i) => i) }, { mode: "crawl", popular: [[8888, 9999]], config: { crawlMaxPages: 7 } });
    let blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map((block) => block.length), [120, 120, 120, 60]);
    blocks.forEach(assertSorted);
    assert(site.requests.every((request) => request.startsWith("plain/")));
});

test("popular works are put in the block they belong in", async() => {
    let site = makeSite({
        1000: range(1, 60, () => 2000),
        500: range(101, 60, () => 600),
        100: range(201, 60, () => 150),
    }, { popular: [[901, 5000], [902, 700], [903, 20], [1, 2000]] });
    let blocks = await readAll(site.sort);
    let find = (id) => blocks.findIndex((block) => ids(block).includes(id));
    assert.deepEqual([901, 902, 1].map(find), [0, 1, 0]);
    assert.equal(ids(blocks[0])[0], 901);
    // This one has too few bookmarks for any tier, so it's shown with the regular search.
    assert.equal(find(903), 3);
});

test("unknown counts are sorted using their tag", async() => {
    let site = makeSite({ 1000: [[1, 1200]], 500: [[2, 700], [3, 3000], [4, 5]] });
    site.counts.delete("2");
    site.counts.delete("1");
    let [block] = await readAll(site.sort);
    assert.deepEqual(ids(block), [3, 1, 2, 4]);
    assert.equal(block[1].bookmarkCount, null);
});

test("tiers below exactMinTier aren't sorted or merged with ones that are", async() => {
    let site = makeSite({ 1000: [[1, 1000], [2, 2000]], 500: [[3, 500], [4, 900]] }, { config: { exactMinTier: 1000, tailMaxPages: 0 } });
    let blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map(ids), [[2, 1], [3, 4]]);
    assert.deepEqual(site.countRequests, [2]);
});

test("an interrupted block is retried without losing anything", async() => {
    let searches = { 1000: range(1, 100, (i) => 1000 + i), 500: range(201, 100, (i) => 500 + i) };
    let expected = (await readAll(makeSite(searches).sort)).map(ids);

    let site = makeSite(searches);
    for(let stopAt of ["1000/1", "1000/2"])
    {
        let abort = new AbortController();
        site.beforeFetch = async({ tier, page }) => {
            if(`${tier}/${page}` == stopAt)
                abort.abort();
        };
        await assert.rejects(site.sort.nextBlock({ signal: abort.signal }));
    }
    site.beforeFetch = async() => { };
    assert.deepEqual((await readAll(site.sort)).map(ids), expected);
});

test("a failed search can be retried", async() => {
    let site = makeSite({ 1000: [[1, 1000]] });
    site.beforeFetch = async() => { throw new Error("failed"); };
    await assert.rejects(site.sort.nextBlock(), /failed/);
    assert.equal(site.requests.length, 4);
    site.beforeFetch = async() => { };
    assert.deepEqual(ids(await site.sort.nextBlock()), [1]);
});

test("a work listed twice in popular works is only used once", async() => {
    let site = makeSite({ 1000: [[1, 1000]] }, { popular: [[9, 5000], [9, 5000]] });
    assert.deepEqual(ids(await site.sort.nextBlock()), [9, 1]);
    assert.deepEqual(site.countRequests, [2]);
});

test("an empty page in the middle of a tier is retried", async() => {
    let empty = { works: [], lastPage: 1 };
    let searches = { 1000: range(1, 300, () => 1000) };

    // Page 3 works the second time.
    let site = makeSite(searches);
    site.beforeFetch = async({ tier, page, retry }) => tier == 1000 && page == 3 && !retry? empty:null;
    assert.equal((await readAll(site.sort)).flat().length, 300);

    // Page 3 never works, but the pages after it do.
    site = makeSite(searches);
    site.beforeFetch = async({ tier, page }) => tier == 1000 && page == 3? empty:null;
    assert.equal((await readAll(site.sort)).flat().length, 240);

    // Give up if everything is empty, instead of requesting every page.
    site = makeSite({ 1000: range(1, 6000, () => 1000) });
    site.beforeFetch = async({ tier, page }) => tier == 1000 && page >= 3? empty:null;
    assert.equal((await readAll(site.sort)).flat().length, 120);
    assert(site.requests.filter((request) => request.startsWith("1000/")).length <= 6);
});

test("blocks are kept small unless counts are cached", async() => {
    let searches = { 1000: range(1, 25, (i) => 1000 + i), 500: range(101, 100, (i) => 500 + i), 100: range(301, 10, () => 100) };
    let blocks = await readAll(makeSite(searches).sort);
    assert.deepEqual(blocks.map((block) => block.length), [25, 100, 10]);
    blocks.forEach(assertSorted);

    let cached = await readAll(makeSite(searches, { countUncached: async() => 0 }).sort);
    assert.deepEqual(cached.map((block) => block.length), [125, 10]);
});

test("blocks aren't split if they'd only have a few works", async() => {
    // This is the size of 東方Project's top tiers.
    let searches = {
        1000: range(1, 4, () => 1000),
        500: range(101, 46, () => 500),
        100: range(201, 130, () => 100),
    };
    let blocks = await readAll(makeSite(searches).sort);
    assert.deepEqual(blocks.map((block) => block.length), [50, 130]);
});

test("minimum bookmarks", async() => {
    let site = makeSite({
        1000: [[1, 1500]],
        500: [[2, 700], [3, 2000]],
        100: [[4, 5000]],
        plain: [[5, 999], [6, 1000]],
    }, { config: { minBookmarks: 1000 }, popular: [[7, 900], [8, 1200]] });
    let blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map(ids), [[3, 1, 8], [6]]);
    assert(!site.requests.some((request) => request.startsWith("100/")));
});

test("hidden works aren't counted or returned", async() => {
    let site = makeSite({ 1000: [[1, 1000], [2, 1100]], 500: [[3, 500]], plain: [[2, 1100], [4, 5]] },
        { hidden: [2, 3, 9], popular: [[9, 5000]] });
    assert.deepEqual((await readAll(site.sort)).map(ids), [[1], [4]]);
    assert.deepEqual(site.countRequests, [1, 1]);

    // If the only tagged works are hidden, don't say that there aren't any.
    site = makeSite({ 1000: [[1, 1000]], plain: [[4, 5]] }, { hidden: [1] });
    assert.deepEqual((await readAll(site.sort)).map(ids), [[4]]);
    assert(!site.statuses.some(({ type }) => type == "no-tiers"));
});

test("very small searches are completely sorted", async() => {
    let site = makeSite({ 1000: [[5, 1000]], plain: range(1, 100, (i) => (i * 37) % 100) }, { config: { exactMaxPages: 2 } });
    let blocks = await readAll(site.sort);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].length, 100);
    assertSorted(blocks[0]);
    assert(!site.statuses.some(({ type }) => type == "no-tiers"));
});

test("small searches are completely covered, and large ones aren't", async() => {
    let config = { exactMaxPages: 2, smallMaxPages: 10, tailMaxPages: 5 };
    let site = makeSite({ 1000: [[1, 1000]], plain: range(1, 540, (i) => i) }, { config });
    assert.equal((await readAll(site.sort)).flat().length, 540);

    site = makeSite({ 1000: [[9999, 1000]], plain: range(1, 660, (i) => i) }, { config });
    assert.equal((await readAll(site.sort)).flat().length, 301);
});

test("crawling reports how far back it went", async() => {
    let site = makeSite({ plain: range(1, 600, (i) => i) }, { mode: "crawl", config: { crawlMaxPages: 7 } });
    await readAll(site.sort);
    let coverage = site.statuses.filter(({ type }) => type == "coverage");
    assert.deepEqual(coverage, Array(4).fill({ type: "coverage", oldestDate: "2020-01-01" }));

    // If we've seen everything, there's nothing to report.
    site = makeSite({ plain: range(1, 100, (i) => i) }, { mode: "crawl" });
    await readAll(site.sort);
    assert(!site.statuses.some(({ type }) => type == "coverage"));
});

test("searching stops if everything is hidden", async() => {
    let site = makeSite({ 1000: range(1, 6000, () => 1000) }, { hidden: range(1, 6000, () => 0).map(([id]) => id) });
    assert.deepEqual(await readAll(site.sort), []);
    assert(site.requests.length < 30, `${site.requests.length} requests`);
    assert.equal(site.statuses.filter(({ type }) => type == "gave-up").length, 1);
});

test("the tail is split into small blocks", async() => {
    // This is based on a search with 354 works, where 17 are tagged.
    let site = makeSite({ 1000: range(1, 17, (i) => 1000 + i), plain: range(1, 354, (i) => (i * 37) % 900) });
    let blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map((block) => block.length), [17, 103, 120, 60]);
    blocks.forEach(assertSorted);

    // If it's short, the whole search is loaded.
    site = makeSite({ 1000: range(1, 17, (i) => 1000 + i), plain: range(1, 354, (i) => (i * 37) % 900) }, { config: { smallMaxPages: 10 } });
    blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map((block) => block.length), [17, 103, 120, 114]);
    assert.equal(new Set(blocks.flatMap(ids)).size, 354);
});

test("the first blocks are kept small unless counts are cached", async() => {
    let searches = { 1000: range(1, 170, (i) => 1000 + i) };
    let config = { limitFirstBlocks: true };
    let blocks = await readAll(makeSite(searches, { config }).sort);
    assert.deepEqual(blocks.map((block) => block.length), [60, 110]);
    blocks.forEach(assertSorted);
    assert.equal(new Set(blocks.flatMap(ids)).size, 170);

    // Only the first page is loaded for the first block.
    let site = makeSite(searches, { config });
    await site.sort.nextBlock();
    assert(!site.requests.includes("1000/2"));

    // If counts are cached, there's no reason to split it.
    blocks = await readAll(makeSite(searches, { config, countUncached: async() => 0 }).sort);
    assert.deepEqual(blocks.map((block) => block.length), [170]);

    // If only some of them are cached, show those first.  This doesn't request any pages twice.
    let countUncached = async(works) => works.filter(({ illustId }) => Number(illustId) > 60).length;
    site = makeSite(searches, { config, countUncached });
    blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map((block) => block.length), [60, 110]);
    assert.equal(new Set(site.requests).size, site.requests.length);

    // This also applies if nothing is tagged, and in crawl mode.
    searches = { plain: range(1, 300, (i) => i) };
    for(let mode of ["hybrid", "crawl"])
    {
        blocks = await readAll(makeSite(searches, { config, mode }).sort);
        assert.deepEqual(blocks.map((block) => block.length), [60, 120, 120]);
    }

    // If there's almost nothing in the first block, the next one is kept small too.
    blocks = await readAll(makeSite({ 1000: [[901, 1000]], ...searches }, { config }).sort);
    assert.deepEqual(blocks.map((block) => block.length), [1, 60, 120, 120]);
});

test("very small searches are completely sorted even if the first block is limited", async() => {
    for(let mode of ["hybrid", "crawl"])
    {
        let site = makeSite({ plain: range(1, 100, (i) => (i * 37) % 100) }, { mode, config: { exactMaxPages: 2, limitFirstBlocks: true } });
        let blocks = await readAll(site.sort);
        assert.deepEqual(blocks.map((block) => block.length), [100]);
        assertSorted(blocks[0]);
    }
});

test("works are reported before their counts are loaded", async() => {
    let events = [];
    let site = makeSite({ 1000: [[1, 1000], [2, 1100], [3, 1200]] }, {
        hidden: [3],
        onBlockGathered: (works) => events.push(ids(works)),
        getCounts: async() => {
            events.push("counts");
            return new Map();
        },
    });
    await site.sort.nextBlock();
    assert.deepEqual(events, [[1, 2], "counts"]);
});

test("exact tags", () => {
    assert(hasExactTags(["初音ミク", "VOCALOID", "1000users入り"], "初音ミク vocaloid"));
    assert(hasExactTags(["Ａ"], " a　-b "));
    assert(!hasExactTags(["初音ミクV3"], "初音ミク"));
    assert(!hasExactTags(["a"], "a b"));
});

test("works with unknown counts aren't hidden by a minimum", async() => {
    let site = makeSite({
        1000: [[1, 1500], [2, 1200]],
        500: [[3, 2000]],
        plain: [[4, 10], [5, 3000]],
    }, { config: { minBookmarks: 1000 } });
    site.counts.delete("2");
    site.counts.delete("3");
    let blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map(ids), [[1, 2, 3], [5]]);
    assert.equal(site.statuses.some(({ type }) => type == "gave-up"), false);
});

test("only works that will probably be shown are reported early", async() => {
    let gathered = [];
    let onBlockGathered = (works) => gathered.push(ids(works));
    let searches = { 1000: [[1, 1500]], 500: [[2, 700]], plain: [[3, 5]] };
    await readAll(makeSite(searches, { onBlockGathered }).sort);
    assert.deepEqual(gathered, [[1, 2], [3]]);

    gathered = [];
    await readAll(makeSite(searches, { onBlockGathered, config: { minBookmarks: 1000 } }).sort);
    assert.deepEqual(gathered, [[1], []]);
});

test("the whole search can be loaded without tiers", async() => {
    let site = makeSite({ plain: range(1, 900, (i) => i) }, { useTiers: false, loadWholeSearch: true });
    let blocks = await readAll(site.sort);
    assert.equal(blocks.flat().length, 900);
    assert(blocks.every((block) => block.length <= 120));
    blocks.forEach(assertSorted);
    assert.deepEqual(site.statuses.filter(({ type }) => type != "searching" && type != "counting"), []);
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
    let blocks = await readAll(site.sort);
    assert.deepEqual(blocks.map(ids), [[2, 1, 3]]);
    assert.equal(blocks[0][0].viewCount, 5000);
});
