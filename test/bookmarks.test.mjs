import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSettings } from './lib/browser.mjs';

const { default: Actions } = await import('../web/vview/misc/actions.js');
const { default: MediaCache } = await import('../web/vview/misc/media-cache.js');
const { default: MediaCacheMappings } = await import('../web/vview/misc/media-cache-mappings.js');
const { helpers } = await import('../web/vview/misc/helpers.js');

const mediaId = "illust:1-0";

function makeResponse(bookmarkData=null)
{
    return {
        body: {
            id: "1", illustId: "1", illustType: 0, illustTitle: "title", userId: "2", userName: "user", pageCount: 1,
            width: 100, height: 100, bookmarkCount: 10, likeCount: 5, viewCount: 100, tags: { tags: [{ tag: "a" }] },
            urls: {
                original: "https://i.pximg.net/img-original/1_p0.png",
                regular: "https://i.pximg.net/img-master/1_p0_master1200.jpg",
                small: "https://i.pximg.net/c/540x540_70/img-master/1_p0_master1200.jpg",
            },
            createDate: "2026-01-01T00:00:00+09:00", aiType: 0, bookmarkData,
        },
    };
}

// Set up the app with a work from a search.  get returns responses to API requests, and post is given changes.
function setup({ settings={}, bookmarkData=null, get=async() => makeResponse(bookmarkData) }={})
{
    let posted = [];
    let messages = [];
    helpers.pixivRequest = {
        get,
        post: async(url, data) => {
            posted.push({ url, ...data });
            return { body: { last_bookmark_id: url.endsWith("/add") && bookmarkData == null? "9":null } };
        },
    };

    globalThis.ppixiv = {
        settings: makeSettings({ recent_bookmark_tags: "[]", ...settings }),
        message: { show: (message) => messages.push(message) },
        tagTranslations: { addTranslations: () => { } },
        extraImageData: { loadAllPagesForIllust: async() => ({}) },
        guessImageUrl: { addInfo: () => { } },
        extraCache: {
            loadBookmarkDetails: async() => ["a"],
            updateCachedBookmarkTags: () => { },
            getLikedRecently: () => true,
        },
    };

    let mediaCache = ppixiv.mediaCache = new MediaCache();
    let { id, urls, tags, bookmarkCount, likeCount, viewCount, ...info } = makeResponse(bookmarkData).body;
    mediaCache.addFullMediaInfo({ ...info, mediaId, tagList: ["a"], previewUrls: [urls.small], extraData: {}, full: false });

    let getBookmark = () => mediaCache.getMediaInfoSync(mediaId, { full: false }).bookmarkData;
    return { mediaCache, posted, messages, getBookmark };
}

test("private bookmarks stay private when changing tags", async() => {
    // Artist pages always say that bookmarks are public.
    let bookmarkData = { id: "5", private: false };
    let { posted, getBookmark } = setup({ bookmarkData, get: async() => makeResponse({ id: "5", private: true }) });
    await Actions.bookmarkAdd(mediaId, { tags: ["a", "b"] });
    assert.equal(posted[0].restrict, 1);
    assert.equal(getBookmark().private, true);

    // This also happens if we already knew that it's private.
    let known = setup({ bookmarkData, get: async() => makeResponse({ id: "5", private: true }) });
    let { mediaCache } = known;
    await mediaCache.getMediaInfo(mediaId);
    let info = mediaCache.getMediaInfoSync(mediaId)._info;
    await mediaCache.addFullMediaInfo({ ...info, full: false, bookmarkData: { id: "5", private: false } });
    assert.equal(known.getBookmark().private, true);
    await Actions.bookmarkAdd(mediaId, { tags: ["a", "b"] });
    assert.equal(known.posted[0].restrict, 1);

    // Full info can still say that it's public now, and it can be a different bookmark.
    await mediaCache.addFullMediaInfo({ ...info, bookmarkData: { id: "5", private: false } });
    assert.equal(known.getBookmark().private, false);
    await mediaCache.addFullMediaInfo({ ...info, bookmarkData: { id: "5", private: true } });
    await mediaCache.addFullMediaInfo({ ...info, full: false, bookmarkData: { id: "6", private: false } });
    assert.equal(known.getBookmark().private, false);

    // If we can't find out, don't change it.
    let failed = setup({ bookmarkData, get: async() => ({ error: true, message: "Offline" }) });
    await Actions.bookmarkAdd(mediaId, { tags: ["a", "b"] });
    assert.deepEqual(failed.posted, []);
    assert.match(failed.messages[0], /Offline/);

    // We don't need to know if it's being changed.
    let changed = setup({ bookmarkData, get: async() => assert.fail() });
    await Actions.bookmarkAdd(mediaId, { tags: ["a", "b"], private: true });
    assert.equal(changed.posted[0].restrict, 1);
});

test("only new bookmarks are private by default", async() => {
    let settings = { bookmark_privately_by_default: true };

    let { posted, getBookmark } = setup({ settings });
    await Actions.bookmarkAdd(mediaId, { private: null });
    assert.equal(posted[0].restrict, 1);
    assert.deepEqual(getBookmark(), { id: "9", private: true });

    // Changing tags or bookmarking again doesn't make an existing bookmark private.
    for(let options of [{ tags: ["a", "b"] }, { tags: ["b"], private: null }])
    {
        let { posted, getBookmark } = setup({ settings, bookmarkData: { id: "5", private: false } });
        await Actions.bookmarkAdd(mediaId, options);
        assert.equal(posted.length, 1);
        assert.equal(posted[0].restrict, 0);
        assert.deepEqual(posted[0].tags, options.tags);
        assert.deepEqual(getBookmark(), { id: "5", private: false });
    }

    let existing = setup({ settings, bookmarkData: { id: "5", private: false } });
    await Actions.bookmarkAdd(mediaId, {});
    assert.deepEqual(existing.posted, []);

    // It can still be changed explicitly.
    await Actions.bookmarkAdd(mediaId, { private: true });
    assert.equal(existing.posted[0].bookmarkRestrict, "private");
    assert.deepEqual(existing.getBookmark(), { id: "5", private: true });
});

test("bookmarks without an ID are loaded before changing them", async() => {
    let get = async() => makeResponse({ id: "5", private: false });
    let { posted, getBookmark } = setup({ bookmarkData: { private: false }, get });
    await Actions.bookmarkRemove(mediaId);
    assert.deepEqual(posted[0].bookmarkIds, ["5"]);
    assert.equal(getBookmark(), null);

    // If that fails, say so and don't send anything.
    let failed = setup({ bookmarkData: { private: false }, get: async() => ({ error: true, message: "Offline" }) });
    await Actions.bookmarkRemove(mediaId);
    assert.deepEqual(failed.posted, []);
    assert.deepEqual(failed.messages, ["Couldn't load the bookmark: Offline"]);
});

test("bookmark IDs from full info are kept", async() => {
    let { mediaCache, getBookmark } = setup({ bookmarkData: { id: "5", private: false } });
    let info = mediaCache.getMediaInfoSync(mediaId, { full: false, safe: false });
    mediaCache.addFullMediaInfo({ ...info._info, bookmarkData: { private: true } });
    assert.deepEqual(getBookmark(), { id: "5", private: true });

    let { remappedMediaInfo } = MediaCacheMappings.remapPartialMediaInfo({
        illust_id: 1, is_bookmarked: true, bookmark_id: 7, bookmark_illust_restrict: "1", illust_type: "0",
        illust_upload_timestamp: 1, url: "https://i.pximg.net/c/240x480/img-master/1_p0_master1200.jpg",
    }, "rankings");
    assert.deepEqual(remappedMediaInfo.bookmarkData, { id: "7", private: true });
});

test("bookmarks changed while a work is loading are kept", async() => {
    let finish;
    let get = () => new Promise((resolve) => { finish = () => resolve(makeResponse(null)); });
    let { mediaCache, getBookmark } = setup({ get });

    let load = mediaCache.getMediaInfo(mediaId);
    await Actions.bookmarkAdd(mediaId, {});
    finish();

    // The response is from before the bookmark was added.
    let mediaInfo = await load;
    assert.equal(mediaInfo.full, true);
    assert.deepEqual(getBookmark(), { id: "9", private: false });

    // Loading it again gives us the current bookmark.
    let refresh = mediaCache.refreshMediaInfo(mediaId);
    finish();
    await refresh;
    assert.equal(getBookmark(), null);
});

test("partial info still works if loading full info failed", async() => {
    let { mediaCache, posted, messages } = setup({ get: async() => ({ error: true, message: "Offline" }) });
    assert.equal(await mediaCache.getMediaInfo(mediaId), null);
    assert.equal(mediaCache.hasMediaLoadError(mediaId), true);
    assert.equal((await mediaCache.getMediaInfo(mediaId, { full: false })).illustTitle, "title");

    await Actions.bookmarkAdd(mediaId, {});
    assert.equal(posted.length, 1);

    // If we don't have anything, show the error.
    messages.length = 0;
    await Actions.bookmarkAdd("illust:2-0", {});
    assert.equal(posted.length, 1);
    assert.deepEqual(messages, ["Couldn't load this work: Offline"]);
});
