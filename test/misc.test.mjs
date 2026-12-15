import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSettings } from './lib/browser.mjs';
import { mergeSelectedTags } from '../web/vview/misc/bookmark-tag-changes.js';
import { parseWebUrl, resolvePixivLink } from '../web/vview/util/web-url.js';
import { requiredForFollows } from '../web/vview/util/recaptcha.js';
import { changeSearchTag, hasExcludedTags, splitExcludedTags } from '../web/vview/misc/search-tags.js';
import { downloadFiles } from '../web/vview/misc/download-files.js';
import SeenWorks from '../web/vview/misc/seen-works.js';
import NewWorks, { getSearchKey } from '../web/vview/misc/new-works.js';

const { getSearchRequest, getSearchResults } = await import('../web/vview/sites/pixiv/search-request.js');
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

    // Pixiv does this for other searches.
    assert.deepEqual(getSearchRequest(search("a -b", "tag"), { tags: "a -b", page: 1 }).excludedTags, []);
});

test("seen works are remembered, and old ones are forgotten", async() => {
    const day = 24*60*60*1000;
    let now = 1000*day, enabled = true;
    let storage = makeStorage({ 1: now - 10*day, 2: now - 400*day });
    let seen = new SeenWorks({ storage, now: () => now, isEnabled: () => enabled });
    let changes = [];
    seen.addEventListener("changed", (e) => changes.push(e.illustId));

    let adding = seen.add("3");
    await seen.loaded;
    await adding;
    assert.ok(seen.has("1") && !seen.has("2") && seen.has("3"));
    assert.deepEqual([...storage.data.keys()], ["1", "3"]);
    assert.ok(changes.includes("3"));

    // Nothing is seen or stored if this is turned off.
    enabled = false;
    await seen.add("4");
    assert.ok(!seen.has("1"));
    enabled = true;
    assert.ok(seen.has("1") && !seen.has("4"));

    await seen.clear();
    assert.equal(seen.size, 0);
    assert.equal(storage.data.size, 0);
});

test("seen works are shared between tabs", async() => {
    let channels = [];
    let makeChannel = () => {
        let channel = new EventTarget();
        channel.postMessage = (data) => {
            for(let other of channels)
                if(other != channel)
                    other.dispatchEvent(Object.assign(new Event("message"), { data }));
        };
        channels.push(channel);
        return channel;
    };
    let [a, b] = [0, 1].map(() => new SeenWorks({ storage: makeStorage(), channel: makeChannel() }));
    await a.add("1");
    assert.ok(b.has("1"));
    await b.clear();
    assert.ok(!a.has("1"));
});

test("new works since the last visit", async() => {
    const minute = 60*1000;
    let now = 1000*minute;
    let storage = makeStorage();
    let newWorks = new NewWorks({ storage, now: () => now });
    let key = getSearchKey(" A　b ");
    assert.equal(key, "search/a b");

    // Nothing is new the first time.
    assert.equal(await newWorks.countNew(key, ["5"]), null);
    assert.equal(await newWorks.visit(key, ["10", "9"]), null);

    // Checking doesn't count as a visit.
    assert.equal(await newWorks.countNew(key, ["12", "11", "10"]), 2);
    assert.equal(await newWorks.countNew(key, ["12", "11", "10"]), 2);

    now += 60*minute;
    assert.equal(await newWorks.getBaseline(key), 10);
    assert.equal(await newWorks.visit(key, ["12", "11", "10"]), 10);

    // Reloading soon after keeps the marks.
    now += 10*minute;
    assert.equal(await newWorks.visit(key, ["13", "12"]), 10);
    assert.equal(await newWorks.countNew(key, ["13"]), 0);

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
