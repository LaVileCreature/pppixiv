// Exporting and importing the user's data.
import test from 'node:test';
import assert from 'node:assert/strict';
import './lib/browser.mjs';

globalThis.BroadcastChannel = class
{
    addEventListener() { }
    postMessage() { }
};
globalThis.document ??= { };

const { default: PopularityIndexes } = await import('/vview/sites/pixiv/popularity-indexes.js');
const { default: NewWorks } = await import('/vview/misc/new-works.js');
const { importEntries, exportEntries } = await import('/vview/misc/data-export.js');

function makeStorage()
{
    let data = new Map();
    return {
        data,
        get: async(key) => data.get(key) ?? null,
        getAll: async() => new Map(data),
        set: async(key, value) => { data.set(key, value); },
        multiSet: async(values) => { for(let [key, value] of Object.entries(values)) data.set(key, value); },
        deleteMatching: async() => { },
    };
}

// Set up a browser with nothing in it.
function setup()
{
    let popularityIndexes = new PopularityIndexes();
    let worksStorage = new Map();
    popularityIndexes._storage = makeStorage();
    popularityIndexes._getWorksStorage = (id) => {
        if(!worksStorage.has(id))
            worksStorage.set(id, makeStorage());
        return worksStorage.get(id);
    };

    let settings = new Map();
    globalThis.ppixiv = {
        popularityIndexes,
        newWorks: new NewWorks({ storage: makeStorage() }),
        settings: { getAll: () => new Map(settings), setAll: (values) => { for(let [key, value] of values) settings.set(key, value); } },
        extraImageData: { export: async() => [] },
    };
    return { settings, worksStorage };
}

let makeIndex = (options={}) => ({ id: "1", tags: "a", start: null, end: null, minBookmarks: 100, everyWork: false, state: "finished", error: null, createdAt: 1, ...options });

// Return what's exported, as it would be in a file.
async function getExportedData()
{
    return JSON.parse(JSON.stringify(await exportEntries()));
}

async function addIndex(index, progress, works)
{
    await ppixiv.popularityIndexes._storage.multiSet({ [index.id]: index, [`${index.id}/progress`]: progress });
    await ppixiv.popularityIndexes._getWorksStorage(index.id).multiSet(Object.fromEntries(works.map((work) => [work.illustId, work])));
}

test("everything is the same after exporting and importing", async() => {
    let { settings } = setup();
    settings.set("a", [1, 2]);
    let works = Array.from({ length: 12000 }, (_, i) => ({ illustId: String(i), tags: ["a"], bookmarkCount: i }));
    await addIndex(makeIndex({ autoUpdate: "daily" }), { sources: [], workCount: 12000, finishedAt: 5, savedAt: 5 }, works);
    await ppixiv.newWorks.visit("search/a", ["5"]);
    let exported = await getExportedData();

    setup();
    assert.deepEqual(await importEntries(exported), ["1 setting", "1 popularity index"]);
    assert.deepEqual(await getExportedData(), exported);

    // There's nothing new the second time, other than settings.
    assert.deepEqual(await importEntries(exported), ["1 setting"]);
});

test("newer data isn't replaced", async() => {
    setup();
    await addIndex(makeIndex(), { sources: [], workCount: 1, savedAt: 5 }, [{ illustId: "1" }]);
    await ppixiv.newWorks._storage.multiSet({ a: { newest: 1, visitedAt: 5 }, b: { newest: 1, visitedAt: 5 } });
    let exported = await getExportedData();

    let { worksStorage } = setup();
    let progress = { sources: [], workCount: 0, savedAt: 6 };
    await addIndex(makeIndex(), progress, []);
    await ppixiv.newWorks._storage.multiSet({ a: { newest: 2, visitedAt: 6 }, b: { newest: 2, visitedAt: 4 } });
    await importEntries(exported);
    assert.equal(worksStorage.get("1").data.size, 0);
    assert.deepEqual(await ppixiv.newWorks.export(), { a: { newest: 2, visitedAt: 6 }, b: { newest: 1, visitedAt: 5 } });

    // Older ones are replaced, unless they're being worked on.
    progress.savedAt = 4;
    await addIndex(makeIndex({ state: "running" }), progress, []);
    await importEntries(exported);
    assert.equal(worksStorage.get("1").data.size, 0);

    await addIndex(makeIndex({ state: "paused" }), progress, []);
    await importEntries(exported);
    assert.equal(worksStorage.get("1").data.size, 1);
});

test("files from older versions can be imported", async() => {
    let { settings } = setup();
    assert.deepEqual(await importEntries([{ type: "settings", data: { a: 1, b: 2 } }]), ["2 settings"]);
    assert.equal(settings.get("b"), 2);
});
