// Load Pixiv's low-resolution images: thumbnails and 1200x1200 images.
//
// These are kept for a very long time by ImageCache.  We can only do that if we download them with
// GM.xmlHttpRequest, since Pixiv doesn't let pages read its images.  If that isn't available or doesn't
// work, the browser loads them normally.
//
// Original images aren't stored, since they'd quickly use all of the space.

import ImageCache from '/vview/misc/image-cache.js';
import KeyStorage from '/vview/misc/key-storage.js';
import { downloadPixivImage } from '/vview/util/gm-download.js';
import { helpers } from '/vview/misc/helpers.js';

// Store images for ImageCache.
class ImageStorage extends KeyStorage
{
    constructor()
    {
        super("ppixiv-images", {
            upgradeDb: (e) => {
                // This index lets us see how big images are and when they were used without reading them.
                let store = e.target.result.createObjectStore("ppixiv-images");
                store.createIndex("usage", ["usedAt", "size"]);
            },
        });
    }

    // Unlike KeyStorage.set, wait until this is really stored.  If we're out of space, we only find out at
    // the end.
    async set(url, entry)
    {
        await this.dbOp((db) => new Promise((resolve, reject) => {
            let store = this.getStore(db);
            store.transaction.oncomplete = () => resolve();
            store.transaction.onabort = () => reject(store.transaction.error);
            store.put(entry, url);
        }));
    }

    async getUsage()
    {
        return await this.dbOp((db) => new Promise((resolve, reject) => {
            let results = [];
            let request = this.getStore(db, "readonly").index("usage").openKeyCursor();
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                let cursor = request.result;
                if(cursor == null)
                {
                    resolve(results);
                    return;
                }

                let [usedAt, size] = cursor.key;
                results.push({ url: cursor.primaryKey, usedAt, size });
                cursor.continue();
            };
        })) ?? [];
    }
}

// Priorities for setLowResImage.
export const ImagePriority = Object.freeze({
    other: 0,

    // Thumbnails that are near the part of a search that's on screen, and ones that are on screen.
    nearby: 1,
    onscreen: 2,

    // The image being viewed.
    viewing: 3,
});

let _imageCache = null;
function getImageCache()
{
    if(_imageCache != null)
        return _imageCache;

    const sizeKey = "ppixiv-images-size";
    _imageCache = new ImageCache({
        download: (url, { signal }) => downloadPixivImage(url, { signal }),
        storage: new ImageStorage(),
        getAlternateUrl: (url) => helpers.pixiv.getRegularJpegUrl(url),
        getQuota: async() => (await navigator.storage?.estimate?.())?.quota ?? Infinity,
        sizeStorage: {
            load: () => JSON.parse(localStorage.getItem(sizeKey)),
            save: (size) => localStorage.setItem(sizeKey, JSON.stringify(size)),
        },
    });

    // Ask the browser not to delete these if the disk is getting full.  Firefox asks the user about this, so
    // don't do it there.
    if(navigator.userAgent.indexOf("Firefox/") == -1)
        navigator.storage?.persist?.().catch(() => { });

    return _imageCache;
}

// The image that each <img> is loading or displaying: { url, abort, loaded }.
let _images = new WeakMap();

// Display a low-resolution image in an <img>, replacing any previous one.  If url is null, clear it.
//
// Always use this instead of setting src, and use getLowResImageUrl to find out what it's displaying.  src is
// a temporary URL, and isn't set until we have the image.
//
// Return a promise which resolves to the same thing as waitForImageLoad: null when the image has loaded,
// "failed" if it couldn't be loaded, or "aborted" if it was replaced first.
//
// Images with a higher priority are loaded first.  This can be a function, see ImageCache.get.
export function setLowResImage(img, url, { priority=ImagePriority.other }={})
{
    url ??= null;
    let current = _images.get(img);
    if((current?.url ?? null) == url)
        return current?.loaded ?? Promise.resolve(null);

    current?.abort.abort();
    img.removeAttribute("src");
    _images.delete(img);
    if(url == null)
        return Promise.resolve(null);

    let abort = new AbortController();
    let loaded = loadImage(img, url, { signal: abort.signal, priority });
    _images.set(img, { url, abort, loaded });
    return loaded;
}

// Return the URL that was given to setLowResImage, or null if there isn't one.
export function getLowResImageUrl(img)
{
    return _images.get(img)?.url ?? null;
}

let _loggedError = false;

async function loadImage(img, url, { signal, priority })
{
    if(helpers.pixiv.isLowResImageUrl(url))
    {
        let imageCache = getImageCache();
        try {
            // If this is already in memory, set src immediately.
            img.src = imageCache.getLoaded(url) ?? await waitForImageUrl(imageCache, url, { signal, priority });

            let result = await waitForLoad(img, { signal });
            if(result != "failed")
                return result;

            // What we have isn't a valid image, so don't keep it.
            console.log("Stored image is invalid:", url);
            imageCache.remove(url);
        } catch(e) {
            if(signal.aborted)
                return "aborted";

            // If this doesn't work at all, don't log it for every image.
            if(!_loggedError)
                console.log("Couldn't download image to store it:", url, e);
            _loggedError = true;
        }
    }

    // Let the browser load it.
    img.src = url;
    let result = await waitForLoad(img, { signal });

    let jpegUrl = helpers.pixiv.getRegularJpegUrl(url);
    if(result != "failed" || jpegUrl == null)
        return result;

    img.src = jpegUrl;
    return await waitForLoad(img, { signal });
}

async function waitForImageUrl(imageCache, url, { signal, priority })
{
    let objectUrl = await imageCache.get(url, { signal, priority });
    signal.throwIfAborted();
    return objectUrl;
}

// This is like waitForImageLoad, but it doesn't change the image if it's aborted, since it's already being
// used for something else.
function waitForLoad(img, { signal })
{
    return new Promise((resolve) => {
        if(signal.aborted || (img.complete && img.naturalWidth > 0))
        {
            resolve(signal.aborted? "aborted":null);
            return;
        }

        let listeners = new AbortController();
        let finish = (result) => {
            listeners.abort();
            resolve(result);
        };
        img.addEventListener("load", () => finish(null), { signal: listeners.signal });
        img.addEventListener("error", () => finish("failed"), { signal: listeners.signal });
        signal.addEventListener("abort", () => finish("aborted"), { signal: listeners.signal });
    });
}
