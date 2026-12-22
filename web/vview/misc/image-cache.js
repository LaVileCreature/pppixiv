// Keep images for a very long time, so they don't have to be downloaded again.
//
// Pixiv tells browsers to keep images for a year, but they don't last nearly that long.  The browser's
// cache has a limited size and is shared by every site, and original images are big enough to push
// everything else out of it.  This stores images ourself instead.  Images never expire, and are only
// deleted if we run out of space, starting with the ones that haven't been used for the longest time.
//
// Image URLs have the time the image was uploaded in them, so if an artist replaces an image it has a new
// URL, and we never show an old one.
//
// See low-res-images.js for how this is used.  This doesn't depend on the rest of the application, so it
// can be tested with node --test.

import RequestCache from '/vview/misc/request-cache.js';

export const imageCacheDefaults = Object.freeze({
    // The most space to use, in bytes, and the most to use of what the browser lets the site store.  If
    // we go over this, delete images until we're using pruneTo of it, so we don't do this constantly.
    maxSize: 5*1024*1024*1024,
    maxQuota: 0.5,
    pruneTo: 0.9,

    // How long to remember the browser's limit, and how often to count how much is really stored.  Both of these
    // get slow when a lot of images are stored.
    quotaInterval: 10*60*1000,
    recountInterval: 24*60*60*1000,

    // Only update the time an image was last used if it's this old.  This has to store the image again.
    touchInterval: 24*60*60*1000,

    // The number of images to download at once.
    concurrency: 16,

    // Recently used images are kept ready to display, up to this many bytes.
    maxMemory: 100*1024*1024,
});

function getImageType(url)
{
    // Pixiv's WebP images still end with .jpg:
    //
    // https://i.pximg.net/c/1200x1200_90_webp/img-master/img/.../12345678_p0_master1200.jpg
    if(/\/c\/[^\/]*_webp\//.test(url))
        return "image/webp";
    else if(/\.png$/i.test(url))
        return "image/png";
    else if(/\.gif$/i.test(url))
        return "image/gif";
    else
        return "image/jpeg";
}

export default class ImageCache
{
    constructor({
        // Download an image: download(url, { signal }).  Returns an ArrayBuffer.
        download,

        // Where to store images, as { blob, size, usedAt }.  This has the same functions as KeyStorage, and
        // getUsage(), which returns [{ url, size, usedAt }] with the least recently used first.  If this is
        // null, images are only kept in memory.
        storage=null,

        // Return the URL of another version of the same image, or null if there isn't one.  This is used if we
        // already have it, or if the image can't be downloaded.
        getAlternateUrl=(url) => null,

        // Return the number of bytes the browser lets us store.
        getQuota=async() => Infinity,

        // An object with load() and save(state), to remember about how much is stored across page loads.  If
        // this is shared between tabs, they'll keep track of it together.
        sizeStorage=null,

        createObjectURL=(blob) => URL.createObjectURL(blob),
        revokeObjectURL=(url) => URL.revokeObjectURL(url),
        now=() => Date.now(),
        config={},
    })
    {
        this._config = { ...imageCacheDefaults, ...config };
        this._downloadImage = download;
        this._storage = storage;
        this._getAlternateUrl = getAlternateUrl;
        this._getQuota = getQuota;
        this._sizeStorage = sizeStorage;
        this._createObjectURL = createObjectURL;
        this._revokeObjectURL = revokeObjectURL;
        this._now = now;

        // url -> { objectUrl, size }, with the least recently used first.
        this._memory = new Map();
        this._memorySize = 0;

        // Requests that are running.  This is only used to share requests, and doesn't remember results.
        this._requests = new RequestCache({ isValid: () => false, maxEntries: Infinity });

        // Downloads that are waiting to start, and the number that are running.
        this._queue = [];
        this._running = 0;

        // url -> a set of functions that return the priority of an image, one for each get() that's waiting.
        this._priorities = new Map();

        // The next batch of images to read from storage.  See _readStored.
        this._nextRead = null;

        // Changes to storage are made one at a time.  This is the most recent one.
        this._lastWrite = Promise.resolve();

        // About how much is stored: { size, countedAt }, or null if we haven't checked yet.  This is saved to
        // sizeStorage, and other tabs may change it, so call _loadStoredSize before using it.
        this._storedSize = null;

        // The most recent result of getQuota: { quota, checkedAt }.
        this._quota = null;
    }

    // If an image is ready to display, return a URL for it, otherwise return null.
    //
    // This always returns the same URL while the image is in memory.  Browsers can display an image right away
    // if its URL was displayed recently, so recreating thumbnails doesn't make them flicker.
    getLoaded(url)
    {
        let entry = this._memory.get(url);
        if(entry == null)
            return null;

        // Move this to the end.
        this._memory.delete(url);
        this._memory.set(url, entry);
        return entry.objectUrl;
    }

    // Return a URL to display an image, downloading it if we don't have it.  This throws an exception if it
    // can't be downloaded.
    //
    // Images with a higher priority are downloaded first.  If priority is a function, it's called when we're
    // choosing what to download next, so it can change while the image is waiting.
    async get(url, { signal=null, priority=0 }={})
    {
        signal?.throwIfAborted();

        let objectUrl = this.getLoaded(url);
        if(objectUrl != null)
            return objectUrl;

        let getPriority = () => typeof priority == "function"? priority():priority;
        let priorities = this._priorities.get(url) ?? new Set();
        this._priorities.set(url, priorities);
        priorities.add(getPriority);
        try {
            let { response } = await this._requests.get(url, ({ signal }) => this._load(url, { signal }), { signal });
            return response;
        } finally {
            priorities.delete(getPriority);
            if(priorities.size == 0 && this._priorities.get(url) == priorities)
                this._priorities.delete(url);
        }
    }

    // If an image is needed by more than one thing, use the highest priority.
    _getPriority(url)
    {
        let priorities = [...this._priorities.get(url) ?? []];
        return Math.max(...priorities.map((getPriority) => getPriority()));
    }

    // Forget an image.
    async remove(url)
    {
        this._removeFromMemory(url);
        await this._write(async() => {
            await this._storage.delete(url);

            let alternateUrl = this._getAlternateUrl(url);
            if(alternateUrl != null)
                await this._storage.delete(alternateUrl);
        });
    }

    async _load(url, { signal })
    {
        let alternateUrl = this._getAlternateUrl(url);
        let stored = [this._readStored(url)];
        if(alternateUrl != null)
            stored.push(this._readStored(alternateUrl));
        stored = await Promise.all(stored);
        signal.throwIfAborted();

        let blob = stored[0] ?? stored[1];
        if(blob == null)
        {
            blob = await this._download(url, { signal, alternateUrl });

            // Don't wait for this, so it doesn't delay displaying the image.
            this._store(url, blob);
        }

        return this._addToMemory(url, blob);
    }

    _addToMemory(url, blob)
    {
        this._removeFromMemory(url);

        let objectUrl = this._createObjectURL(blob);
        this._memory.set(url, { objectUrl, size: blob.size });
        this._memorySize += blob.size;

        // Always keep the one we just added.
        for(let oldUrl of [...this._memory.keys()])
        {
            if(this._memorySize <= this._config.maxMemory || oldUrl == url)
                break;
            this._removeFromMemory(oldUrl);
        }

        return objectUrl;
    }

    _removeFromMemory(url)
    {
        let entry = this._memory.get(url);
        if(entry == null)
            return;

        // This doesn't affect images that are already displaying it.
        this._revokeObjectURL(entry.objectUrl);
        this._memory.delete(url);
        this._memorySize -= entry.size;
    }

    // Return an image from storage, or null if we don't have it.
    async _readStored(url)
    {
        if(this._storage == null)
            return null;

        // Thumbnails are usually requested many at a time, so read them together.
        if(this._nextRead == null)
        {
            let urls = [];
            let entries = Promise.resolve().then(() => {
                this._nextRead = null;
                return this._storage.multiGet(urls);
            }).catch((e) => {
                console.log("Couldn't load stored images:", e);
                return [];
            });
            this._nextRead = { urls, entries };
        }

        let { urls, entries } = this._nextRead;
        let idx = urls.push(url) - 1;
        let entry = (await entries)[idx];
        if(!(entry?.blob?.size > 0))
            return null;

        // Remember that this is still being used.
        if(this._now() - entry.usedAt > this._config.touchInterval)
            this._write(() => this._storage.set(url, { ...entry, usedAt: this._now() }));

        return entry.blob;
    }

    async _download(url, { signal, alternateUrl=null })
    {
        await this._waitForTurn(url, { signal });
        try {
            try {
                return await this._downloadBlob(url, { signal });
            } catch(e) {
                if(signal.aborted || alternateUrl == null)
                    throw e;

                console.log("Couldn't download image, trying another version:", url, e);
                return await this._downloadBlob(alternateUrl, { signal });
            }
        } finally {
            this._running--;
            this._startDownloads();
        }
    }

    async _downloadBlob(url, { signal })
    {
        let data = await this._downloadImage(url, { signal });
        signal.throwIfAborted();

        let blob = new Blob([data], { type: getImageType(url) });
        if(blob.size == 0)
            throw new Error("The image is empty");
        return blob;
    }

    // Wait until we can start a download.
    _waitForTurn(url, { signal })
    {
        return new Promise((resolve, reject) => {
            let onabort = () => {
                this._queue.splice(this._queue.indexOf(entry), 1);
                reject(signal.reason);
            };

            let entry = {
                url,
                start: () => {
                    signal.removeEventListener("abort", onabort);
                    resolve();
                },
            };

            signal.addEventListener("abort", onabort, { once: true });
            this._queue.push(entry);
            this._startDownloads();
        });
    }

    _startDownloads()
    {
        while(this._running < this._config.concurrency && this._queue.length > 0)
        {
            // If several images have the same priority, start the one that's been waiting the longest.
            let priorities = this._queue.map(({ url }) => this._getPriority(url));
            let idx = priorities.indexOf(Math.max(...priorities));
            let [entry] = this._queue.splice(idx, 1);
            this._running++;
            entry.start();
        }
    }

    // Change storage after any previous changes finish.  This is only a cache, so errors are only logged.
    _write(func)
    {
        if(this._storage == null)
            return this._lastWrite;

        this._lastWrite = this._lastWrite.then(func).catch((e) => {
            console.log("Couldn't update stored images:", e);
        });
        return this._lastWrite;
    }

    _store(url, blob)
    {
        return this._write(async() => {
            let entry = { blob, size: blob.size, usedAt: this._now() };
            try {
                await this._storage.set(url, entry);
            } catch(e) {
                // If there's no space, delete some older images and try again once.
                if(e?.name != "QuotaExceededError")
                    throw e;

                await this._prune({ outOfSpace: true });
                await this._storage.set(url, entry);
            }

            let storedSize = this._loadStoredSize();
            if(storedSize != null)
                this._saveStoredSize({ ...storedSize, size: storedSize.size + blob.size });
            await this._prune();
        });
    }

    // Return about how much is stored, or null if it needs to be counted.
    _loadStoredSize()
    {
        let saved = this._storedSize;
        try {
            saved = this._sizeStorage?.load() ?? saved;
        } catch(e) {
            console.log("Couldn't load the size of stored images:", e);
        }

        // If this is in the future, the system clock changed.
        let age = this._now() - saved?.countedAt;
        if(!Number.isFinite(saved?.size) || !(age >= 0 && age < this._config.recountInterval))
            return null;
        return saved;
    }

    _saveStoredSize(storedSize)
    {
        this._storedSize = storedSize;
        try {
            this._sizeStorage?.save(storedSize);
        } catch(e) {
            console.log("Couldn't save the size of stored images:", e);
        }
    }

    // Return the most we should store.
    async _getMaxSize()
    {
        let now = this._now();
        if(this._quota == null || now - this._quota.checkedAt > this._config.quotaInterval)
            this._quota = { quota: await this._getQuota(), checkedAt: now };

        let { maxSize, maxQuota } = this._config;
        return Math.min(maxSize, this._quota.quota * maxQuota);
    }

    // If we're storing too much, delete the images that haven't been used for the longest time.  If outOfSpace
    // is true, delete some even if we're below our own limit.
    async _prune({ outOfSpace=false }={})
    {
        // If we're out of space, the quota probably changed.
        if(outOfSpace)
            this._quota = null;

        let { pruneTo } = this._config;
        let maxSize = await this._getMaxSize();
        if(!outOfSpace && this._loadStoredSize()?.size <= maxSize)
            return;

        // Check how much is really stored.
        let entries = await this._storage.getUsage();
        let storedSize = entries.reduce((total, { size }) => total + size, 0);
        if(outOfSpace)
            maxSize = Math.min(maxSize, storedSize);

        if(outOfSpace || storedSize > maxSize)
        {
            let urls = [];
            for(let { url, size } of entries)
            {
                if(storedSize <= maxSize * pruneTo)
                    break;
                urls.push(url);
                storedSize -= size;
            }

            console.log(`Deleting ${urls.length} stored images that haven't been used recently`);
            await this._storage.multiDelete(urls);
        }

        this._saveStoredSize({ size: storedSize, countedAt: this._now() });
    }
}
