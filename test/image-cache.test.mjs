// Run with: node --test test/
import './lib/browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

let { default: ImageCache } = await import('../web/vview/misc/image-cache.js');
let { isLowResImageUrl, getRegularImageUrl, getRegularJpegUrl } = await import('../web/vview/util/pixiv.js');

const day = 24*60*60*1000;

// Let everything that's ready run.
let settle = () => new Promise((resolve) => setImmediate(resolve));

// Keep stored images in memory.
class FakeStorage
{
    constructor()
    {
        this.entries = new Map();
        this.reads = [];
        this.writes = 0;
        this.usageReads = 0;

        // If set, act like the browser doesn't let us store more than this.
        this.quota = Infinity;
    }

    get size() { return [...this.entries.values()].reduce((total, { size }) => total + size, 0); }

    async multiGet(urls)
    {
        this.reads.push([...urls]);
        return urls.map((url) => this.entries.get(url));
    }

    async set(url, entry)
    {
        this.writes++;
        if(this.size + entry.size > this.quota)
            throw Object.assign(new Error("Full"), { name: "QuotaExceededError" });
        this.entries.set(url, entry);
    }

    async delete(url) { this.entries.delete(url); }
    async multiDelete(urls) { urls.forEach((url) => this.entries.delete(url)); }
    async getUsage()
    {
        this.usageReads++;
        let usage = [...this.entries].map(([url, { size, usedAt }]) => ({ url, size, usedAt }));
        return usage.sort((lhs, rhs) => lhs.usedAt - rhs.usedAt);
    }
}

// Create a cache with images that are 10 bytes.  If manual is true, downloads don't finish until finish(url)
// is called.
function makeCache({ storage=new FakeStorage(), manual=false, ...options }={})
{
    let state = { storage, time: 1000*day, downloads: [], aborted: [], revoked: [] };
    let waiting = new Map();
    let nextId = 0;
    state.finish = async(url) => { waiting.get(url)(); await settle(); };
    state.cache = new ImageCache({
        storage,
        now: () => state.time,
        createObjectURL: () => `blob:${nextId++}`,
        revokeObjectURL: (url) => state.revoked.push(url),
        download: (url, { signal }) => new Promise((resolve, reject) => {
            state.downloads.push(url);
            signal.addEventListener("abort", () => { state.aborted.push(url); reject(signal.reason); });
            let finish = () => resolve(new ArrayBuffer(10));
            if(manual)
                waiting.set(url, finish);
            else
                finish();
        }),
        ...options,
    });

    // Wait for changes to storage to finish.
    state.saved = async() => { await settle(); await state.cache._lastWrite; };
    return state;
}

test("images are only downloaded once, even a long time later", async() => {
    let first = makeCache();
    assert.equal(first.cache.getLoaded("a"), null);
    let url = await first.cache.get("a");
    assert.equal(first.cache.getLoaded("a"), url);
    assert.equal(await first.cache.get("a"), url);
    assert.deepEqual(first.downloads, ["a"]);
    await first.saved();

    // Open the page again years later.
    let second = makeCache({ storage: first.storage });
    second.time += 3000*day;
    assert.ok(await second.cache.get("a"));
    assert.deepEqual(second.downloads, []);
});

test("images requested together are read together", async() => {
    let { cache, storage } = makeCache();
    await Promise.all([cache.get("a"), cache.get("b"), cache.get("c")]);
    assert.deepEqual(storage.reads, [["a", "b", "c"]]);
});

test("requests are shared, and only cancelled if nothing needs them", async() => {
    let { cache, downloads, aborted, finish } = makeCache({ manual: true });
    let abort1 = new AbortController(), abort2 = new AbortController();
    let get1 = cache.get("a", { signal: abort1.signal });
    let get2 = cache.get("a", { signal: abort2.signal });
    await settle();
    assert.deepEqual(downloads, ["a"]);

    abort1.abort();
    await assert.rejects(get1, { name: "AbortError" });
    assert.deepEqual(aborted, []);
    await finish("a");
    assert.ok(await get2);

    let abort3 = new AbortController();
    let get3 = cache.get("b", { signal: abort3.signal });
    await settle();
    abort3.abort();
    await assert.rejects(get3, { name: "AbortError" });
    assert.deepEqual(aborted, ["b"]);

    // It can be requested again.
    let get4 = cache.get("b");
    await settle();
    await finish("b");
    assert.ok(await get4);
});

test("only a few images are downloaded at once, and important ones are first", async() => {
    let { cache, downloads, finish } = makeCache({ manual: true, config: { concurrency: 2 } });
    let abort = new AbortController();
    let gets = [cache.get("a"), cache.get("b"), cache.get("c", { signal: abort.signal }), cache.get("d"), cache.get("e")];
    gets[2].catch(() => { });
    await settle();
    assert.deepEqual(downloads, ["a", "b"]);

    // e is already waiting, and becomes important.
    let important = cache.get("e", { priority: 1 });
    await finish("a");
    assert.deepEqual(downloads, ["a", "b", "e"]);

    // c is cancelled before it starts, so it's never downloaded.
    abort.abort();
    await finish("b");
    assert.deepEqual(downloads, ["a", "b", "e", "d"]);
    await finish("e");
    await finish("d");
    assert.equal(await important, await gets[4]);
});

test("priorities can change while images are waiting", async() => {
    let { cache, downloads, finish } = makeCache({ manual: true, config: { concurrency: 1 } });
    let onscreen = new Set(["b"]);
    let get = (url) => cache.get(url, { priority: () => onscreen.has(url)? 1:0 });
    let gets = ["a", "b", "c", "d", "e", "f"].map(get);
    await settle();

    // Scroll before anything else is downloaded.
    onscreen = new Set(["d", "e"]);

    // Something else needs f too, and it's more important.  It's cancelled after that.
    let abort = new AbortController();
    let other = cache.get("f", { priority: 2, signal: abort.signal });
    await finish("a");
    assert.deepEqual(downloads, ["a", "f"]);
    abort.abort();
    await assert.rejects(other);

    for(let url of ["f", "d", "e", "b"])
        await finish(url);
    assert.deepEqual(downloads, ["a", "f", "d", "e", "b", "c"]);
    await finish("c");
    await Promise.all(gets);
    assert.equal(cache._priorities.size, 0);
});

test("failed downloads aren't stored, and don't block others", async() => {
    let fail = true;
    let { cache, storage, saved } = makeCache({
        config: { concurrency: 1 },
        download: async() => {
            if(fail)
                throw new Error("HTTP 404");
            return new ArrayBuffer(10);
        },
    });
    await assert.rejects(cache.get("a"), /404/);
    await saved();
    assert.equal(storage.entries.size, 0);

    fail = false;
    assert.ok(await cache.get("a"));

    let empty = makeCache({ download: async() => new ArrayBuffer(0) });
    await assert.rejects(empty.cache.get("a"), /empty/);
});

test("the images that haven't been used for the longest are deleted when there are too many", async() => {
    let state = makeCache({ config: { maxSize: 100, pruneTo: 0.8, touchInterval: day } });
    for(let i = 0; i < 10; ++i)
    {
        state.time += 2*day;
        await state.cache.get(`${i}`);
        await state.saved();
    }
    assert.equal(state.storage.size, 100);

    // Use the oldest image again in a new tab.
    let tab = makeCache({ storage: state.storage, config: { maxSize: 100, pruneTo: 0.8, touchInterval: day } });
    tab.time = state.time + 2*day;
    await tab.cache.get("0");
    await tab.saved();

    tab.time += 2*day;
    await tab.cache.get("new");
    await tab.saved();
    assert.deepEqual([...state.storage.entries.keys()].sort(), ["0", "4", "5", "6", "7", "8", "9", "new"]);
});

test("the size of everything is only counted once a day, and shared between tabs", async() => {
    let saved = null, quotaChecks = 0;
    let options = {
        storage: new FakeStorage(),
        sizeStorage: { load: () => saved, save: (size) => { saved = structuredClone(size); } },
        getQuota: async() => { quotaChecks++; return 200; },
    };
    let first = makeCache(options), second = makeCache(options);
    for(let i = 0; i < 4; ++i)
    {
        await first.cache.get(`first${i}`);
        await first.saved();
        await second.cache.get(`second${i}`);
        await second.saved();
    }
    assert.equal(saved.size, 80);
    assert.equal(options.storage.usageReads, 1);
    assert.equal(quotaChecks, 2);

    // Count again before deleting anything.
    await first.cache.get("a");
    await first.cache.get("b");
    await first.cache.get("c");
    await first.saved();
    assert.equal(options.storage.usageReads, 2);
    assert.equal(options.storage.size, 90);
    assert.equal(saved.size, 90);

    // If this is wrong, it's fixed a day later.
    saved.size = 10;
    first.time += 2*day;
    await first.cache.get("d");
    await first.saved();
    assert.equal(saved.size, 100);
    assert.equal(quotaChecks, 3);
});

test("using an image often doesn't keep storing it again", async() => {
    let { storage, saved, cache } = makeCache();
    await cache.get("a");
    await saved();

    let tab = makeCache({ storage });
    tab.time += 1000;
    await tab.cache.get("a");
    await tab.saved();
    assert.equal(storage.writes, 1);
});

test("only part of the browser's quota is used", async() => {
    let { cache, storage, saved } = makeCache({ getQuota: async() => 100 });
    for(let i = 0; i < 20; ++i)
        await cache.get(`${i}`);
    await saved();
    assert.ok(storage.size <= 50, `${storage.size}`);
    assert.ok(storage.entries.has("19"));
});

test("if the browser runs out of space, older images are replaced", async() => {
    let state = makeCache();
    state.storage.quota = 50;
    for(let i = 0; i < 8; ++i)
    {
        state.time += 1000;
        await state.cache.get(`${i}`);
        await state.saved();
    }
    assert.ok(state.storage.entries.has("7"));
    assert.ok(!state.storage.entries.has("0"));
});

test("images still work if they can't be stored", async() => {
    let storage = new FakeStorage();
    storage.multiGet = storage.set = async() => { throw new Error("Broken"); };
    let { cache, saved } = makeCache({ storage });
    assert.ok(await cache.get("a"));
    await saved();

    assert.ok(await makeCache({ storage: null }).cache.get("a"));
});

test("only recently used images are kept in memory", async() => {
    let { cache, revoked } = makeCache({ config: { maxMemory: 30 } });
    let a = await cache.get("a"), b = await cache.get("b");
    await cache.get("c");
    cache.getLoaded("a");
    await cache.get("d");
    assert.deepEqual(revoked, [b]);
    assert.equal(cache.getLoaded("a"), a);
    assert.equal(cache.getLoaded("b"), null);
});

test("invalid images can be removed", async() => {
    let { cache, storage, downloads } = makeCache();
    await cache.get("a");
    await cache.remove("a");
    assert.equal(storage.entries.size, 0);
    assert.equal(cache.getLoaded("a"), null);
    await cache.get("a");
    assert.deepEqual(downloads, ["a", "a"]);
});

test("another version of an image is used if we have it, or if downloading fails", async() => {
    let getAlternateUrl = (url) => url.endsWith(".webp")? url.replace(".webp", ".jpg"):null;
    let first = makeCache({ getAlternateUrl });
    await first.cache.get("a.jpg");
    await first.saved();

    let second = makeCache({ storage: first.storage, getAlternateUrl });
    await second.cache.get("a.webp");
    await second.cache.get("b.webp");
    assert.deepEqual(second.downloads, ["b.webp"]);

    let downloads = [];
    let third = makeCache({ getAlternateUrl, download: async(url) => {
        downloads.push(url);
        if(url != "a.jpg")
            throw new Error("HTTP 404");
        return new ArrayBuffer(10);
    }});
    assert.ok(await third.cache.get("a.webp"));
    await assert.rejects(third.cache.get("b.webp"), /404/);
    assert.deepEqual(downloads, ["a.webp", "a.jpg", "b.webp", "b.jpg"]);
    await third.saved();
    assert.deepEqual([...third.storage.entries.keys()], ["a.webp"]);

    // Both are removed if the image is invalid.
    await second.cache.remove("a.webp");
    assert.deepEqual([...second.storage.entries.keys()], ["b.webp"]);
});

test("1200x1200 images", () => {
    let path = "img-master/img/2014/12/18/23/09/24/12345678_p0_master1200.jpg";
    let url = getRegularImageUrl(`https://i.pximg.net/c/540x540_70/${path}`);
    assert.equal(url, `https://i.pximg.net/c/1200x1200_90_webp/${path}`);
    assert.ok(isLowResImageUrl(url));
    assert.equal(getRegularJpegUrl(url), `https://i.pximg.net/${path}`);
    assert.equal(getRegularJpegUrl(`https://i.pximg.net/c/540x540_70/${path}`), null);
    assert.equal(getRegularImageUrl("https://i.pximg.net/c/540x540_70/custom-thumb/img/1_p0_custom1200.jpg"), null);
    assert.equal(getRegularImageUrl(null), null);
});

test("only low-resolution images of works are stored", () => {
    let path = "img/2014/12/18/23/09/24/12345678_p0";
    assert.ok(isLowResImageUrl(`https://i.pximg.net/c/540x540_70/img-master/${path}_master1200.jpg`));
    assert.ok(isLowResImageUrl(`https://i.pximg.net/c/250x250_80_a2/custom-thumb/${path}_custom1200.jpg`));
    assert.ok(isLowResImageUrl(`https://i.pximg.net/img-master/${path}_master1200.jpg`));
    assert.ok(!isLowResImageUrl(`https://i.pximg.net/img-original/${path}.jpg`));
    assert.ok(!isLowResImageUrl("https://i.pximg.net/user-profile/img/2020/01/01/00/00/00/1_170.jpg"));
    assert.ok(!isLowResImageUrl("https://i.pximg.net/img-zip-ugoira/img/2020/01/01/00/00/00/1_ugoira600x600.zip"));
    assert.ok(!isLowResImageUrl("http://127.0.0.1:8235/thumb/file:/a.jpg"));
    assert.ok(!isLowResImageUrl(null));
});
