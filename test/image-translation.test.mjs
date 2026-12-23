import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { makeSettings } from './lib/browser.mjs';

globalThis.document = { documentElement: { dataset: { } }, createElement: () => ({ appendChild: () => { } }) };
globalThis.ppixiv = { };
const { default: ImageTranslations } = await import('../web/vview/misc/image-translation.js');

const mediaId = "illust:1-0";
const page = (number) => `illust:1-${number - 1}`;

function makeTranslations({ pageCount=10 }={})
{
    // Tell ImageTranslations about changes to settings.
    let settings = makeSettings({ translation_language: "ENG" }), listeners = [];
    ppixiv.settings = {
        ...settings,
        addEventListener: (key, listener) => listeners.push(listener),
        set: (key, value) => {
            settings.set(key, value);
            for(let listener of listeners)
                listener();
        },
    };

    let mediaInfo = { mediaId, pageCount };
    ppixiv.mediaCache = { getMediaInfoSync: () => mediaInfo, getMediaInfo: async() => mediaInfo };

    let translations = new ImageTranslations();
    translations.started = [];
    translations._translateImage = async(mediaInfo, page) => {
        let language = ppixiv.settings.get("translation_language");
        translations.started.push(`${page + 1} ${language}`);
        await sleep(20);
        return `https://example.com/${language}/${page + 1}`;
    };
    translations.setDisplayedMediaId(mediaId);
    return translations;
}

test("changing settings while translating doesn't stop translation", async() => {
    let translations = makeTranslations({ pageCount: 5 });
    translations.setTranslationsEnabled(mediaId, true);
    assert.deepEqual(translations.started, ["1 ENG", "2 ENG", "3 ENG"]);

    ppixiv.settings.set("translation_language", "FRA");
    await translations.waitForTranslation(page(5));

    // Results are stored for the settings they were made with.
    for(let number = 1; number <= 5; ++number)
    {
        await translations.waitForTranslation(page(number));
        assert.equal(translations.getTranslationUrl(page(number)), `https://example.com/FRA/${number}`);
    }
    assert.equal(translations._translationRequests.size, 0);

    ppixiv.settings.set("translation_language", "ENG");
    assert.equal(translations.getTranslationUrl(page(1)), "https://example.com/ENG/1");
});

test("pages can be translated after the user stops viewing them", async() => {
    let translations = makeTranslations();
    translations.setTranslationsEnabled(mediaId, true);
    translations.setDisplayedMediaId(null);

    await translations.waitForTranslation(page(8));
    assert.equal(translations.getTranslationUrl(page(8)), "https://example.com/ENG/8");
    assert.deepEqual(translations.started, ["1 ENG", "2 ENG", "3 ENG", "8 ENG"]);
});

test("waiting for a translation stops if translation is turned off", async(t) => {
    t.mock.method(console, "error", () => { });
    let translations = makeTranslations();
    translations.setTranslationsEnabled(mediaId, true);
    let wait = translations.waitForTranslation(page(8));
    translations.setTranslationsEnabled(mediaId, false);
    await wait;
    assert.equal(translations.getTranslationUrl(page(8)), null);
});

test("a work that can't be loaded is only tried once", async() => {
    let translations = makeTranslations(), attempts = 0;
    ppixiv.mediaCache = { getMediaInfoSync: () => null, getMediaInfo: async() => { ++attempts; return null; } };
    translations.setTranslationsEnabled(mediaId, true);
    await sleep(20);
    assert.equal(attempts, 1);
});
