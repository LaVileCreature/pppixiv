import test from 'node:test';
import assert from 'node:assert/strict';
import './lib/browser.mjs';

const { describeFilters, getSavedSearchUrl, getSearchFilters, getTimePeriods, isSameFilters } =
    await import('/vview/misc/saved-search-filters.js');

globalThis.ppixiv = { plocation: new URL("https://www.pixiv.net/artworks/1#ppixiv?page=2") };

let now = new Date(2026, 11, 23, 12);
let getFilters = (search, options) => getSearchFilters(new URL(`https://www.pixiv.net/search?${search}`), { now, ...options });
let getUrl = (filters, options) => getSavedSearchUrl("a b", filters, { now, ...options }).href.replace("https://www.pixiv.net/search?", "");

test("filters are saved and restored", () => {
    for(let search of [
        "s_mode=tag&type=artwork&q=a+b&mode=safe#ppixiv?popsort=hybrid",
        "s_mode=tag&type=artwork&q=a+b&blt=1000&bgt=2000&scd=2026-01-05&ecd=2026-02-05#ppixiv?popsort=crawl&rank=day",
        "s_mode=tag_full&type=manga&q=a+b&wlt=3000&hlt=3000&ratio=-0.5&ai_type=1#ppixiv?hide-bookmarked=1",
        "s_mode=tag&type=artwork&q=a+b&order=popular_male_d&wib=2#ppixiv",
        "s_mode=tag&type=artwork&q=a+b&order=date&unknown=1#ppixiv",
    ])
        assert.equal(getUrl(getFilters(search)), search);

    // Things that aren't filters aren't saved.
    assert.deepEqual(getFilters("q=a&p=3&lang=en&mode=r18&scd=&order=date#ppixiv?page=2&view=illust"), { mode: "r18", order: "date" });

    // Our own sorts replace Pixiv's, and only they can be ranked.
    assert.deepEqual(getFilters("q=a&order=date#ppixiv?popsort=crawl"), { "#popsort": "crawl" });
    assert.deepEqual(getFilters("q=a&order=date#ppixiv?rank=day"), { order: "date" });
});

test("searches like new ones don't have any filters", () => {
    assert.equal(getFilters("q=a&s_mode=tag&type=artwork&mode=all&order=date_d#ppixiv"), null);
    assert.equal(getFilters("q=a#ppixiv?popsort=hybrid", { defaultSort: "hybrid" }), null);

    // If the default is something else, the sort is kept.
    assert.deepEqual(getFilters("q=a#ppixiv", { defaultSort: "hybrid" }), { order: "date_d" });
    assert.deepEqual(getFilters("q=a#ppixiv?popsort=hybrid"), { "#popsort": "hybrid" });
    assert.deepEqual(getFilters("q=a&mode=safe#ppixiv"), { mode: "safe", order: "date_d" });
    assert.equal(getUrl({ mode: "safe", order: "date_d" }), "s_mode=tag&type=artwork&q=a+b&mode=safe#ppixiv");
});

test("times relative to today are updated", () => {
    let later = new Date(2027, 1, 1);
    for(let [name, [scd, ecd]] of Object.entries(getTimePeriods(now)))
    {
        let filters = getFilters(`q=a&scd=${scd}&ecd=${ecd}#ppixiv`);
        assert.deepEqual(filters, { time: name, order: "date_d" });
        [scd, ecd] = getTimePeriods(later)[name];
        assert.equal(getUrl(filters, { now: later }), `s_mode=tag&type=artwork&q=a+b&scd=${scd}&ecd=${ecd}#ppixiv`);
    }

    assert.deepEqual(getTimePeriods(later).week, ["2027-01-25", "2027-02-02"]);
    assert.deepEqual(getTimePeriods(new Date(2026, 2, 31)).month, ["2026-02-28", "2026-04-01"]);
    assert.deepEqual(getTimePeriods(now)["years-ago-2"], ["2023-12-23", "2024-12-23"]);
});

test("comparing filters", () => {
    assert.ok(isSameFilters(null, null));
    assert.ok(isSameFilters({ a: "1", b: "2" }, { b: "2", a: "1" }));
    assert.ok(!isSameFilters({ a: "1" }, { a: "2" }));
    assert.ok(!isSameFilters({ a: "1" }, null));
});

test("describing filters", () => {
    let describe = (search) => describeFilters(getFilters(search)).join(" · ");
    assert.equal(describe("mode=safe&type=manga&blt=1000#ppixiv?popsort=hybrid&rank=day"), "Popular · Per day · All ages · Manga · 1,000+");
    assert.equal(describe("wlt=1000&hlt=1000&wgt=2999&hgt=2999&ratio=0&ai_type=1&unknown=1"), "Newest · Medium-res · Square · No AI");
    assert.equal(describe("wgt=999&hgt=999&order=date"), "Oldest · Low-res");

    let [scd, ecd] = getTimePeriods(now)["years-ago-1"];
    assert.equal(describe(`scd=${scd}&ecd=${ecd}`), "Newest · 1 year ago");
    assert.match(describe("scd=2026-01-05"), /^Newest · Since .*2026/);
});
