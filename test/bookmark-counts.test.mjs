// Run with: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import BookmarkCounts, { parseRetryAfter } from '../web/vview/misc/bookmark-counts.js';

const START = Date.parse("2026-12-15T00:00:00Z");

// Run with a fake clock.  respond({ id, time, requestIdx }) returns { status, json, retryAfter }.
function makeFetcher(respond, { config={}, shared={}, latency=600, ...options }={})
{
    let time = shared.time ?? START;
    let sleepers = [];
    let env = { requests: [], shared };

    let sleep = (ms, { signal }={}) => new Promise((resolve, reject) => {
        let sleeper = { at: time + ms, resolve };
        sleepers.push(sleeper);
        signal?.addEventListener("abort", () => {
            sleepers = sleepers.filter((other) => other != sleeper);
            reject("aborted");
        });
    });

    // Advance the clock to the next sleeper until promise resolves.
    env.run = async(promise) => {
        let running = true;
        promise.finally(() => running = false).catch(() => { });
        while(true)
        {
            await new Promise((resolve) => setImmediate(resolve));
            if(!running)
                break;
            assert(sleepers.length > 0, "deadlock");
            sleepers.sort((lhs, rhs) => lhs.at - rhs.at);
            let sleeper = sleepers.shift();
            time = Math.max(time, sleeper.at);
            sleeper.resolve();
        }
        shared.time = time;
        return await promise;
    };
    env.advance = (ms) => { time += ms; };
    env.now = () => time;
    env.sleep = sleep;

    shared.db ??= { };
    env.counts = new BookmarkCounts({
        sleep,
        now: () => time,
        random: () => 0,
        storage: {
            multiGet: async(keys) => keys.map((key) => shared.db[key]),
            multiSet: async(data) => { Object.assign(shared.db, structuredClone(data)); },
            deleteMatching: async(matches) => {
                shared.prunes = (shared.prunes ?? 0) + 1;
                for(let [key, entry] of Object.entries(shared.db))
                    if(matches(entry))
                        delete shared.db[key];
            },
        },
        rateStorage: {
            load: () => shared.rate ?? null,
            save: (state) => { shared.rate = { ...state }; },
        },
        fetch: async(url, fetchOptions) => {
            let id = url.match(/^\/ajax\/illust\/(\d+)$/)[1];
            env.requests.push({ id, time, options: fetchOptions });
            let { status=200, json={ error: false, body: { bookmarkCount: Number(id) * 10 } }, retryAfter=null } = respond?.({ id, time, requestIdx: env.requests.length - 1 }) ?? { };
            await sleep(latency, fetchOptions);
            return {
                status,
                ok: status == 200,
                headers: new Headers(retryAfter != null? { "Retry-After": retryAfter }:{ }),
                json: async() => json,
            };
        },
        config,
        ...options,
    });
    return env;
}

let makeWorks = (count, createDate="2020-01-01") => Array.from({ length: count }, (_, i) => ({ illustId: String(i+1), createDate }));

test("requests are paced and don't send cookies", async() => {
    let env = makeFetcher(null, { latency: 50 });
    let results = await env.run(env.counts.getMany(makeWorks(30)));
    assert.equal(results.size, 30);
    assert.equal(results.get("7"), 70);
    for(let i = 1; i < env.requests.length; ++i)
        assert(env.requests[i].time - env.requests[i-1].time >= 100);
    assert(env.requests.every(({ options }) => options.credentials == "omit"));
});

test("concurrency is limited", async() => {
    let env = makeFetcher(null, { latency: 10000 });
    await env.run(env.counts.getMany(makeWorks(12)));
    for(let i = 4; i < 12; ++i)
        assert(env.requests[i].time - env.requests[i-4].time >= 10000);
});

test("counts are cached, and new works expire sooner", async() => {
    let shared = { };
    // The last one is 20 days old, so it's cached for a day.
    let works = [...makeWorks(5), { illustId: "100", createDate: "2026-12-14" }, { illustId: "101", createDate: "2026-11-25T00:00:00Z" }];
    let env = makeFetcher(null, { shared });
    await env.run(env.counts.getMany(works));
    await env.run(env.counts.getMany(works));
    assert.equal(env.requests.length, 7);

    // A new page load uses storage.
    shared.time += 4*60*60*1000;
    env = makeFetcher(null, { shared });
    let results = await env.run(env.counts.getMany(works));
    assert.deepEqual(env.requests.map(({ id }) => id), ["100"]);
    assert.equal(results.get("3"), 30);

    env.advance(24*60*60*1000);
    await env.run(env.counts.getMany(works));
    assert.deepEqual(env.requests.map(({ id }) => id), ["100", "100", "101"]);

    // Old works are cached for a month.
    env.advance(30*24*60*60*1000);
    await env.run(env.counts.getMany(works));
    assert.equal(env.requests.length, 3 + 7);
});

test("known counts don't need a request", async() => {
    let env = makeFetcher(null, { getKnownCounts: (id) => id == "1"? { bookmarkCount: 0 }:undefined });
    let results = await env.run(env.counts.getMany(makeWorks(2)));
    assert.deepEqual([...results.entries()], [["1", 0], ["2", 20]]);
    assert.equal(env.requests.length, 1);

    env.advance(1000);
    assert.equal(env.counts.getFetchedAt("1"), env.now());
    assert.ok(env.counts.getFetchedAt("2") <= env.now() - 1000);
    assert.equal(env.counts.getFetchedAt("3"), null);
});

test("deleted works are null and aren't retried", async() => {
    let env = makeFetcher(() => ({ status: 404 }));
    let results = await env.run(env.counts.getMany(makeWorks(10)));
    assert([...results.values()].every((count) => count === null));
    await env.run(env.counts.getMany(makeWorks(10)));
    assert.equal(env.requests.length, 10);
    assert.equal(env.counts.pausedUntil, null);
});

test("a rate limit delays everything, honors Retry-After and slows down once", async() => {
    let limited = new Set(["5", "6"]);
    let env = makeFetcher(({ id, requestIdx }) => requestIdx < 8 && limited.has(id)? { status: 429, retryAfter: "20" }:null);
    let results = await env.run(env.counts.getMany(makeWorks(20)));
    assert.equal(results.get("5"), 50);

    let gaps = env.requests.slice(1).map(({ time }, i) => time - env.requests[i].time);
    let pauseIdx = gaps.findIndex((gap) => gap >= 19000);
    assert(pauseIdx != -1);

    // There's no burst afterwards.
    assert(gaps.slice(pauseIdx + 1).every((gap) => gap >= 200));
    assert.equal(env.shared.rate.interval, 200);
});

test("the interval recovers after successful requests", async() => {
    let env = makeFetcher(null, { shared: { rate: { interval: 200 } } });
    await env.run(env.counts.getMany(makeWorks(50)));
    assert.equal(env.shared.rate.interval, 100);
});

test("repeated failures stop requests, even after reloading", async() => {
    for(let status of [429, 403, 500])
    {
        let shared = { };
        let env = makeFetcher(() => ({ status }), { shared });
        let results = await env.run(env.counts.getMany(makeWorks(200)));
        assert.equal(results.size, 200);
        assert([...results.values()].every((count) => count === null));
        assert(env.requests.length <= 8, `${env.requests.length} requests`);
        assert(env.counts.pausedUntil >= env.now() + 50*1000);

        env = makeFetcher(null, { shared });
        await env.run(env.counts.getMany(makeWorks(200)));
        assert.equal(env.requests.length, 0);

        env.advance(61*1000);
        results = await env.run(env.counts.getMany(makeWorks(3)));
        assert.equal(results.get("3"), 30);
    }
});

test("a long Retry-After stops immediately", async() => {
    let env = makeFetcher(() => ({ status: 429, retryAfter: "600" }));
    let before = env.now();
    await env.run(env.counts.getMany(makeWorks(50)));
    assert(env.requests.length <= 4);
    assert(env.now() - before < 5000);
    assert(env.counts.pausedUntil >= before + 600*1000);
});

test("aborting stops requests and keeps finished counts", async() => {
    let abort = new AbortController();
    let env = makeFetcher(({ requestIdx }) => { if(requestIdx == 20) abort.abort(); });
    await assert.rejects(env.run(env.counts.getMany(makeWorks(100), { signal: abort.signal })));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(env.requests.length, 21);
    assert(Object.keys(env.shared.db).length >= 16);
});

test("Retry-After parsing", () => {
    assert.equal(parseRetryAfter("5", 0), 5000);
    assert.equal(parseRetryAfter("Thu, 01 Jan 1970 00:00:10 GMT", 4000), 6000);
    assert.equal(parseRetryAfter(null, 0), null);
    assert.equal(parseRetryAfter("soon", 0), null);
});

test("storage errors don't stop anything", async() => {
    let env = makeFetcher(null, { storage: {
        multiGet: async() => { throw new Error("storage failed"); },
        multiSet: async() => { throw new Error("storage failed"); },
    } });
    let results = await env.run(env.counts.getMany(makeWorks(100)));
    assert.equal(results.get("100"), 1000);
    assert.equal(env.requests.length, 100);
});

test("all requests stop if something unexpected fails", async() => {
    let env = makeFetcher();
    let onProgress = ({ done }) => { if(done == 10) throw new Error("failed"); };
    await assert.rejects(env.run(env.counts.getMany(makeWorks(100), { onProgress })), /failed/);
    await env.run(env.sleep(60*1000));
    assert(env.requests.length <= 14, `${env.requests.length} requests`);
});

test("an error for one work doesn't slow anything down", async() => {
    for(let status of [200, 403])
    {
        let env = makeFetcher(({ id }) => id % 5 == 0? { status, json: { error: true, message: "Not available", body: [] } }:null);
        let results = await env.run(env.counts.getMany(makeWorks(50)));
        assert.equal(results.get("5"), null);
        assert.equal(results.get("6"), 60);
        assert.equal(env.requests.length, 50);
        assert.equal(env.shared.rate.interval, 100);
        assert.equal(env.counts.cooldownUntil, null);

        // They aren't requested again until later, and they aren't saved.
        assert.equal(await env.counts.countUncached(makeWorks(50)), 0);
        assert.equal(env.shared.db[5], undefined);
        env.advance(61*60*1000);
        assert.equal(await env.counts.countUncached(makeWorks(50)), 10);
    }
});

test("views are only requested if they're needed", async() => {
    let env = makeFetcher(({ id }) => ({ json: { error: false, body: { bookmarkCount: Number(id) * 10, viewCount: Number(id) * 100 } } }), {
        shared: { db: { 1: { bookmarkCount: 5, fetchedAt: START }, 2: { bookmarkCount: null, fetchedAt: START } } },
    });

    // These were saved before we stored views.  The second one was deleted.
    let results = await env.run(env.counts.getMany(makeWorks(2)));
    assert.deepEqual([...results], [["1", 5], ["2", null]]);
    assert.equal(env.counts.getViewCount("1"), null);
    assert.equal(env.requests.length, 0);

    assert.equal(await env.counts.countUncached(makeWorks(2), { needViews: true }), 1);
    results = await env.run(env.counts.getMany(makeWorks(2), { needViews: true }));
    assert.deepEqual([...results], [["1", 10], ["2", null]]);
    assert.equal(env.counts.getViewCount("1"), 100);
    assert.equal(env.shared.db[1].viewCount, 100);

    // If we can't get views, keep the count that we have.
    env = makeFetcher(() => ({ status: 500 }), { shared: { db: { 1: { bookmarkCount: 5, fetchedAt: START } } } });
    results = await env.run(env.counts.getMany(makeWorks(1), { needViews: true }));
    assert.equal(results.get("1"), 5);
});

test("old counts are removed once a day", async() => {
    let day = 24*60*60*1000;
    let shared = { db: { old: { bookmarkCount: 1, fetchedAt: START - 40*day }, recent: { bookmarkCount: 1, fetchedAt: START } } };
    let env = makeFetcher(null, { shared });
    await env.run(env.counts.getMany(makeWorks(1)));
    assert.deepEqual(Object.keys(shared.db).sort(), ["1", "recent"]);

    // Load another page.
    env = makeFetcher(null, { shared });
    await env.run(env.counts.getMany(makeWorks(2)));
    assert.equal(shared.prunes, 1);

    env.advance(2*day);
    await env.run(env.counts.getMany(makeWorks(3)));
    assert.equal(shared.prunes, 2);
});

test("deleted works are saved", async() => {
    let env = makeFetcher(() => ({ status: 404 }));
    await env.run(env.counts.getMany(makeWorks(3)));
    assert.equal(env.shared.db[1].bookmarkCount, null);

    let reloaded = makeFetcher(null, { shared: env.shared });
    assert.equal(await reloaded.counts.countUncached(makeWorks(3)), 0);
});

test("too many errors in a row are treated as a limit", async() => {
    let fail = true;
    let env = makeFetcher(() => fail? { json: { error: true, message: "Rate Limit", body: [] } }:null);
    let results = await env.run(env.counts.getMany(makeWorks(50)));
    assert([...results.values()].every((count) => count === null));
    assert(env.requests.length <= 12, `${env.requests.length} requests`);
    assert(env.counts.pausedUntil != null);

    // The failure isn't cached.
    fail = false;
    env.advance(2*60*1000);
    results = await env.run(env.counts.getMany(makeWorks(50)));
    assert.equal(results.get("1"), 10);
});

test("repeated pauses get longer, and reset after a while", async() => {
    let env = makeFetcher(() => ({ status: 429 }));
    let getPause = async() => {
        await env.run(env.counts.getMany(makeWorks(50)));
        let pause = Math.round((env.counts.pausedUntil - env.now()) / 60000);
        env.advance(env.counts.pausedUntil - env.now() + 1000);
        return pause;
    };
    let pauses = [];
    for(let i = 0; i < 7; ++i)
        pauses.push(await getPause());
    assert.deepEqual(pauses, [1, 2, 4, 8, 16, 20, 20]);

    env.advance(30*60*1000);
    assert.equal(await getPause(), 1);
});

test("tabs share rate limiting", async() => {
    let shared = { };
    let first = makeFetcher(() => ({ status: 429 }), { shared });
    let second = makeFetcher(null, { shared });
    await first.run(first.counts.getMany(makeWorks(50)));

    // The second tab was already open, but still sees that we're paused.
    second.advance(first.now() - second.now());
    assert.equal(second.counts.pausedUntil, first.counts.pausedUntil);
    await second.run(second.counts.getMany(makeWorks(50)));
    assert.equal(second.requests.length, 0);

    // Failures in either tab count.
    shared = { rate: { failuresInARow: 4 } };
    let other = makeFetcher(() => ({ status: 429 }), { shared });
    await other.run(other.counts.getMany(makeWorks(50)));
    assert(other.requests.length <= 4);
    assert(other.counts.pausedUntil != null);

    // Requests are spaced out between tabs.
    shared = { rate: { interval: 100, nextRequestAt: START + 80 } };
    let third = makeFetcher(null, { shared });
    await third.run(third.counts.getMany(makeWorks(1)));
    assert.equal(third.requests[0].time, START + 80);
});

test("the clock moving backwards doesn't stop requests", async() => {
    let env = makeFetcher(null, { shared: { rate: { interval: 100, nextRequestAt: START + 60*60*1000 } } });
    await env.run(env.counts.getMany(makeWorks(1)));
    assert(env.requests[0].time - START <= 100);
});

test("progress includes the cooldown", async() => {
    let env = makeFetcher(({ requestIdx }) => requestIdx == 0? { status: 429, retryAfter: "10" }:null);
    let cooldowns = [];
    await env.run(env.counts.getMany(makeWorks(10), { onProgress: ({ cooldownUntil }) => cooldowns.push(cooldownUntil) }));
    assert(cooldowns.filter((until) => until != null).length > 5);
    assert.equal(cooldowns.at(-1), null);
});

test("counting works that aren't cached", async() => {
    let env = makeFetcher();
    await env.run(env.counts.getMany(makeWorks(5)));
    assert.equal(await env.counts.countUncached(makeWorks(12)), 7);
});

test("background requests wait for everything else", async() => {
    let env = makeFetcher(null, { latency: 50 });
    let background = env.counts.getMany(makeWorks(10), { background: true });
    let foreground = env.counts.getMany(makeWorks(30).slice(10));
    assert.equal(env.counts.busy, true);
    await env.run(Promise.all([background, foreground]));
    assert.equal(env.counts.busy, false);

    let ids = env.requests.map(({ id }) => Number(id));
    assert.equal(ids.length, 30);
    let lastForeground = ids.findLastIndex((id) => id > 10);

    // Only requests that were already running can be before this.
    assert.ok(ids.slice(0, lastForeground).filter((id) => id <= 10).length <= 3);
});

test("known counts are loaded from storage without making requests", async() => {
    let shared = { db: { 1: { bookmarkCount: 10, viewCount: 100, fetchedAt: 0 }, 2: { bookmarkCount: null, fetchedAt: START } } };
    let env = makeFetcher(() => assert.fail("shouldn't make requests"), { shared, getKnownCounts: (id) => id == "3"? { bookmarkCount: 30 }:undefined });
    assert.equal(env.counts.getKnownCount("1"), null);
    assert.equal(await env.counts.loadKnownCounts(["1", "2", "3", "4"]), true);

    // Old counts are used too, but works that don't exist don't have one.
    assert.deepEqual(["1", "2", "3", "4"].map((id) => env.counts.getKnownCount(id)), [10, null, 30, null]);
    assert.equal(await env.counts.loadKnownCounts(["4"]), false);
    assert.equal(env.requests.length, 0);
});

test("loading known counts doesn't stop old ones from being requested again", async() => {
    let shared = { db: { 1: { bookmarkCount: 10, viewCount: 100, fetchedAt: 0 } } };
    let env = makeFetcher(() => ({ status: 200, json: { error: false, body: { bookmarkCount: 20, viewCount: 200 } } }), { shared });
    await env.counts.loadKnownCounts(["1"]);
    let results = await env.run(env.counts.getMany([{ illustId: "1", createDate: "2020-01-01T00:00:00Z" }]));
    assert.equal(results.get("1"), 20);
});
