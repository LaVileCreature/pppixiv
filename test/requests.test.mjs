// Failed requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import './lib/browser.mjs';

const { default: DataSource } = await import('/vview/sites/data-source.js');
const { get, getOrThrow } = await import('/vview/util/pixiv-request.js');
const { default: LoadErrors } = await import('../web/vview/misc/load-errors.js');

globalThis.ppixiv = {
    muting: { getHiddenFilter: () => null },
    mediaCache: { getMediaInfoSync: () => ({ }) },
};

class TestDataSource extends DataSource
{
    constructor()
    {
        super({ url: "https://www.pixiv.net/" });
        this.requests = [];
        this.errors = new Map();
        this.lastPage = 3;
    }

    async loadPageInternal(page)
    {
        this.requests.push(page);
        if(this.errors.has(page))
            throw this.errors.get(page);
        if(page <= this.lastPage)
            return { mediaIds: [`illust:${page}-0`] };
    }
}

// Errors are logged, which is just noise here.
test.beforeEach((t) => {
    t.mock.method(console, "log", () => { });
    t.mock.method(console, "error", () => { });
});

test("a page that failed can be loaded again", async() => {
    let dataSource = new TestDataSource();
    let updates = 0;
    dataSource.addEventListener("updated", () => ++updates);
    assert.equal(await dataSource.loadPage(1), true);

    let error = new Error("HTTP 500");
    dataSource.errors.set(2, error);
    assert.equal(await dataSource.loadPage(2), false);
    assert.equal(dataSource.failedPages.get(2), error);
    assert.equal(dataSource.isPageLoadedOrLoading(2), false);
    assert.equal(dataSource.loadedAllPages, false);
    assert.ok(updates > 0);

    dataSource.errors.clear();
    assert.equal(await dataSource.loadPage(2), true);
    assert.equal(dataSource.failedPages.size, 0);
    assert.deepEqual(dataSource.requests, [1, 2, 2]);
});

test("a failed first page doesn't look like an empty search", async() => {
    let dataSource = new TestDataSource();
    await dataSource.init();
    dataSource.errors.set(1, new Error("HTTP 500"));
    await dataSource.loadPage(1);
    assert.equal(dataSource.hasNoResults, false);

    dataSource.errors.clear();
    dataSource.lastPage = 0;
    await dataSource.loadPage(1);
    assert.equal(dataSource.hasNoResults, true);
});

test("interrupted pages aren't errors", async() => {
    let dataSource = new TestDataSource();
    await dataSource.init();
    dataSource.errors.set(1, new DOMException("Stopped", "AbortError"));
    assert.equal(await dataSource.loadPage(1), false);
    assert.equal(dataSource.failedPages.size, 0);
    assert.equal(dataSource.hasNoResults, false);
    assert.equal(dataSource.isPageLoadedOrLoading(1), false);
});

test("viewing a work that isn't in the results doesn't load more of them", async() => {
    let dataSource = new TestDataSource();
    await dataSource.init();
    await dataSource.loadPage(1);
    assert.equal(await dataSource.getOrLoadNeighboringMediaId("illust:999-0", true), null);
    assert.deepEqual(dataSource.requests, [1]);
    assert.equal(await dataSource.getOrLoadNeighboringMediaId("illust:1-0", true), "illust:2-0");
});

test("hidden works are skipped, and only a few hidden pages are loaded", async(t) => {
    let hidden = new Set(["illust:2-0", "illust:3-0"]);
    t.mock.method(ppixiv.muting, "getHiddenFilter", () => ({ mediaId }) => hidden.has(mediaId));
    t.mock.method(ppixiv.mediaCache, "getMediaInfoSync", (mediaId) => ({ mediaId, pageCount: 1 }));

    let dataSource = new TestDataSource();
    dataSource.lastPage = 20;
    await dataSource.init();
    await dataSource.loadPage(1);
    assert.equal(await dataSource.getOrLoadNeighboringMediaId("illust:1-0", true), "illust:4-0");
    assert.equal(await dataSource.getOrLoadNeighboringMediaId("illust:4-0", false), "illust:1-0");
    assert.deepEqual(dataSource.requests, [1, 2, 3, 4]);

    for(let page = 5; page <= 20; ++page)
        hidden.add(`illust:${page}-0`);
    assert.equal(await dataSource.getOrLoadNeighboringMediaId("illust:4-0", true), null);
    assert.deepEqual(dataSource.requests, [1, 2, 3, 4, 5, 6, 7]);

    // The first work can be hidden too.
    hidden.add("illust:1-0");
    assert.equal(dataSource.idList.getFirstMediaIdToView(), "illust:4-0");
    assert.equal(dataSource.idList.getLastMediaIdToView(), "illust:4-0");
});

test("requests always return a result, and keep the HTTP status", async() => {
    globalThis.realFetch = async() => { throw new TypeError("Failed to fetch"); };
    let result = await get("/ajax/test", {});
    assert.equal(result.error, true);
    assert.equal(result.status, 0);

    globalThis.realFetch = async() => new Response(JSON.stringify({ error: true, message: "Gone" }), { status: 404 });
    await assert.rejects(getOrThrow("/ajax/test", {}), { name: "RequestError", message: "Gone", status: 404 });

    globalThis.realFetch = async() => new Response("<html>", { status: 502, statusText: "Bad Gateway" });
    await assert.rejects(getOrThrow("/ajax/test", {}), { message: "502 Bad Gateway", status: 502 });

    globalThis.realFetch = async() => new Response(JSON.stringify({ error: false, body: 1 }));
    assert.equal((await getOrThrow("/ajax/test", {})).body, 1);
});

test("only missing works are remembered permanently", () => {
    let now = 0;
    let errors = new LoadErrors({ retryAfter: 5000, now: () => now });
    errors.set("1", "Not found", { status: 404 });
    errors.set("2", "Offline");
    assert.ok(errors.has("1") && errors.has("2"));
    assert.ok(errors.isMissing("1") && !errors.isMissing("2"));

    now = 5000;
    assert.ok(errors.has("1") && !errors.has("2"));
    assert.equal(errors.getMessage("2"), "Offline");

    errors.clear("2");
    assert.equal(errors.getMessage("2"), undefined);

    // The user can try again right away, unless it doesn't exist.
    errors.set("2", "Offline");
    errors.clearTemporary();
    assert.ok(errors.has("1") && !errors.has("2"));
});

test("bookmarked works can be hidden", async(t) => {
    let bookmarkData = { "illust:1-0": { id: "1" }, "illust:2-0": null };
    let getMediaInfoSync = (mediaId) => mediaId in bookmarkData? { bookmarkData: bookmarkData[mediaId] }:null;
    t.mock.method(ppixiv.mediaCache, "getMediaInfoSync", getMediaInfoSync);

    class BookmarkableDataSource extends TestDataSource
    {
        get canHideBookmarked() { return true; }
    }

    let dataSource = new BookmarkableDataSource();
    assert.equal(dataSource.getHiddenFilter(), null);

    dataSource.url = new URL("https://www.pixiv.net/#ppixiv?hide-bookmarked=1");
    let getHidden = () => ["illust:1-0", "illust:1-2", "illust:2-0", "user:3"].filter(dataSource.getHiddenFilter());
    assert.deepEqual(getHidden(), ["illust:1-0", "illust:1-2"]);

    // Bookmarking or unbookmarking a work doesn't change the list while the user is looking at it.
    bookmarkData = { "illust:1-0": null, "illust:2-0": { id: "2" } };
    assert.deepEqual(getHidden(), ["illust:1-0", "illust:1-2"]);

    // This isn't used in lists that don't support it, like the user's own bookmarks.
    let otherDataSource = new TestDataSource();
    otherDataSource.url = dataSource.url;
    assert.equal(otherDataSource.getHiddenFilter(), null);
});
