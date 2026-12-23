import test from 'node:test';
import assert from 'node:assert/strict';
import './lib/browser.mjs';

const { defaultFilenameFormat, filenameFields, getDownloadFilename, getFilenameValues, getUnknownFields } =
    await import('/vview/misc/download-filename.js');

function getValues({ pages=1, page=0, ...info }={})
{
    let mangaPages = Array.from({ length: pages }, (_, i) => ({ urls: { original: `https://i.pximg.net/img-original/img/1/123_p${i}.png` } }));
    return getFilenameValues({
        illustId: "123", illustTitle: "title", userId: "5", userName: "old name", createDate: "2026-01-31T01:00:00+09:00",
        tagList: ["a", "b"], mangaPages, ...info,
    }, { userName: "artist", page });
}

let getName = (format, options) => getDownloadFilename(format, getValues(options));

test("the default file names", () => {
    assert.equal(getName(defaultFilenameFormat), "artist - 123 - title");
    assert.equal(getName(defaultFilenameFormat, { pages: 3, page: 1 }), "artist - 123 #2 - title");

    // Every page, in a ZIP.
    assert.equal(getName(defaultFilenameFormat, { pages: 3, page: null }), "artist - 123 - title");
});

test("all fields", () => {
    let format = Object.keys(filenameFields).map((name) => `{${name}}`).join("/");
    assert.equal(getName(format, { pages: 3, page: 1 }), "title_artist_5_123_2_2026-01-31_a b_123_p1");
    assert.equal(getName("{original}", { pages: 3, page: null }), "123");
    assert.equal(getName("[{artist}] {title}"), "[artist] title");

    assert.deepEqual(getUnknownFields("{id} {Id} {} {title}"), ["Id", ""]);
    assert.equal(getName("{id} {name}"), "123 {name}");
});

test("text around the page number is left out if there's no page number", () => {
    for(let [format, onePage, severalPages] of [
        ["{id}_p{page}", "123", "123_p2"],
        ["{id}-{page}-{title}", "123-title", "123-2-title"],
        ["{title} (page {page})", "title", "title (page 2)"],
        ["{title} [{page}] {id}", "title 123", "title [2] 123"],
        ["{title} ({id} #{page})", "title (123)", "title (123 #2)"],
        ["{page} - {title}", "title", "2 - title"],
        ["{title}{page}", "title", "title2"],
        ["Clip{page} {id}", "Clip 123", "Clip2 123"],
    ])
    {
        assert.equal(getName(format), onePage, format);
        assert.equal(getName(format, { pages: 3, page: 1 }), severalPages, format);
    }
    assert.equal(getName("{title} - {tags}", { tagList: [] }), "title");

    // This doesn't change titles.
    assert.equal(getName("{page} {title}", { illustTitle: "- a -" }), "- a -");
});

test("file names are always valid", () => {
    assert.equal(getName("{title}", { illustTitle: `a/b\\c:d*e?f"g<h>i|j\nk` }), "a_b_c_d_e_f_g_h_i_j_k");
    assert.equal(getName("{title}", { illustTitle: "{id}" }), "{id}");
    assert.equal(getName(" "), "123");

    // The ID is always kept if names are too long.
    let getLength = (name) => new TextEncoder().encode(name).length;
    let name = getName(defaultFilenameFormat, { pages: 2, page: 1, illustTitle: "長".repeat(200) });
    assert.match(name, /^artist - 123 #2 - 長+$/);
    assert.ok(getLength(name) <= 220 && getLength(name) > 210);

    name = getName("{title} {tags} {id}", { illustTitle: "🌊".repeat(100), tagList: ["長".repeat(100)] });
    assert.match(name, /^(🌊)+ 長+ 123$/u);
    assert.ok(getLength(name) <= 220);
    assert.ok(getLength(getName("a".repeat(500))) <= 220);
});
