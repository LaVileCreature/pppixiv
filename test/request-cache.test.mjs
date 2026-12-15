// Run with: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import RequestCache from '../web/vview/misc/request-cache.js';

// Make a cache and a load function that returns the number of times it's been called.
function makeCache(options={})
{
    let loads = 0;
    return {
        cache: new RequestCache({ isValid: ({ error }) => !error, ...options }),
        load: async() => ({ value: ++loads }),
    };
}

test("responses are remembered until they expire", async() => {
    let time = 0;
    let { cache, load } = makeCache({ cacheTime: 1000, now: () => time });

    assert.deepEqual(await cache.get("a", load), { response: { value: 1 }, cached: false });
    time = 999;
    assert.deepEqual(await cache.get("a", load), { response: { value: 1 }, cached: true });
    assert.deepEqual(await cache.get("b", load), { response: { value: 2 }, cached: false });
    time = 1000;
    assert.deepEqual(await cache.get("a", load), { response: { value: 3 }, cached: false });
});

test("changing a response doesn't change the cache", async() => {
    let { cache, load } = makeCache();
    let { response } = await cache.get("a", load);
    response.value = "changed";
    assert.equal((await cache.get("a", load)).response.value, 1);
});

test("responses can be reloaded and cleared", async() => {
    let { cache, load } = makeCache();
    await cache.get("a", load);
    assert.deepEqual(await cache.get("a", load, { reload: true }), { response: { value: 2 }, cached: false });
    assert.deepEqual(await cache.get("a", load), { response: { value: 2 }, cached: true });
    cache.clear();
    assert.equal((await cache.get("a", load)).cached, false);
});

test("errors aren't remembered", async() => {
    let { cache, load } = makeCache();
    assert.deepEqual((await cache.get("a", async() => ({ error: true }))).response, { error: true });
    await assert.rejects(cache.get("a", async() => { throw new Error("failed"); }), /failed/);
    assert.deepEqual(await cache.get("a", load), { response: { value: 1 }, cached: false });
});

test("old responses are discarded", async() => {
    let { cache, load } = makeCache({ maxEntries: 2 });
    for(let key of ["a", "b", "c"])
        await cache.get(key, load);
    assert.equal((await cache.get("c", load)).cached, true);
    assert.equal((await cache.get("b", load)).cached, true);
    assert.equal((await cache.get("a", load)).cached, false);
});

test("running requests are shared, and only aborted if nothing needs them", async() => {
    let { cache } = makeCache();
    let finish = null, loadSignal = null, loads = 0;
    let load = ({ signal }) => {
        ++loads;
        loadSignal = signal;
        return new Promise((accept) => { finish = accept; });
    };

    let first = new AbortController(), second = new AbortController();
    let firstResult = cache.get("a", load, { signal: first.signal });
    let secondResult = cache.get("a", load, { signal: second.signal });
    assert.equal(loads, 1);

    // The second request still needs this.
    first.abort();
    await assert.rejects(firstResult, { name: "AbortError" });
    assert.equal(loadSignal.aborted, false);
    finish({ value: 1 });
    assert.deepEqual((await secondResult).response, { value: 1 });

    // Aborting after it finishes doesn't forget it.
    second.abort();
    assert.equal((await cache.get("a", load)).cached, true);

    // If everything is aborted, stop the request and start over next time.
    let third = new AbortController();
    let thirdResult = cache.get("b", load, { signal: third.signal });
    third.abort();
    await assert.rejects(thirdResult, { name: "AbortError" });
    assert.equal(loadSignal.aborted, true);
    let fourthResult = cache.get("b", load);
    assert.equal(loads, 3);
    finish({ value: 2 });
    assert.deepEqual(await fourthResult, { response: { value: 2 }, cached: false });

    await assert.rejects(cache.get("b", load, { signal: third.signal }), { name: "AbortError" });
});
