// Fetch bookmark counts for many works, for popularity-sort.js.
//
// Search results don't include bookmark counts, so we have to make one request per work.
// That's a lot of requests, so this is careful about it: requests are paced and cached, we
// back off when Pixiv tells us to, and we give up for a while if it keeps happening.
//
// Requests are made without cookies, so rate limiting isn't associated with the user's account.
// Pixiv returns counts for all works this way, including R-18 ones.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.

export const bookmarkCountDefaults = Object.freeze({
    // The number of requests to run at once, and the minimum time between starting them.
    concurrency: 4,
    minInterval: 100,

    // If we're rate limited, the interval is doubled up to maxInterval.  It's reduced by
    // recoverStep each time recoverAfter requests in a row succeed.
    maxInterval: 5000,
    recoverAfter: 24,
    recoverStep: 50,

    // The number of times to retry each work, and the delay if the server doesn't give one.
    maxRetries: 2,
    retryDelay: 5000,
    maxRetryDelay: 60*1000,

    // Stop making requests for at least pauseTime after this many failures in a row, or if
    // we're told to wait for longer than maxCooldown.  If this happens again within pauseResetTime
    // of the last time, the pause is doubled, up to maxPauseTime.
    maxFailures: 5,
    maxCooldown: 2*60*1000,
    pauseTime: 60*1000,
    maxPauseTime: 20*60*1000,
    pauseResetTime: 10*60*1000,

    // Counts are cached for the work's age multiplied by cacheAgeFactor, within this range.  Counts
    // change quickly for new works, but a work that's a year old won't change much in a week.
    cacheAgeFactor: 1/20,
    minCacheTime: 3*60*60*1000,
    maxCacheTime: 30*24*60*60*1000,
});

// Parse a Retry-After header, which is either a number of seconds or a date.  Return the delay
// in milliseconds, or null if there isn't one.
export function parseRetryAfter(value, now)
{
    if(!value)
        return null;

    if(/^\s*\d+\s*$/.test(value))
        return parseInt(value) * 1000;

    let date = Date.parse(value);
    return isNaN(date)? null:Math.max(0, date - now);
}

export default class BookmarkCounts
{
    constructor({
        fetch,

        // sleep(ms, { signal }) rejects if signal is aborted.
        sleep,

        now=() => Date.now(),
        random=() => Math.random(),

        // A KeyStorage to store counts in.
        storage=null,

        // An object with load() and save(state), to remember rate limiting across page loads.  If this is
        // shared between tabs, they'll share the same limits.
        rateStorage=null,

        // Return the bookmark count for an illust ID if it's already known from somewhere else.
        getKnownCount=() => null,

        config={},
    })
    {
        this._fetch = fetch;
        this._sleep = sleep;
        this._now = now;
        this._random = random;
        this._storage = storage;
        this._rateStorage = rateStorage;
        this._getKnownCount = getKnownCount;
        this._config = { ...bookmarkCountDefaults, ...config };

        // illustId -> { bookmarkCount, fetchedAt }.  bookmarkCount is null if the work doesn't exist.
        this._cache = new Map();

        this._successesInARow = 0;

        // Rate limiting state.  This is saved to rateStorage, and other tabs may change it, so call
        // _loadRate before using it.
        this._rate = {
            // The current minimum time between requests, and the earliest time the next one can start.
            interval: this._config.minInterval,
            nextRequestAt: 0,

            // The last time we increased interval.
            slowedDownAt: 0,

            // All requests are delayed until cooldownUntil.  We don't make any requests at all until pausedUntil.
            cooldownUntil: 0,
            pausedUntil: 0,

            // The length of the most recent pause.
            pauseTime: 0,

            // The number of requests that have failed since the last successful one.
            failuresInARow: 0,
        };
    }

    _loadRate()
    {
        let saved = null;
        try {
            saved = this._rateStorage?.load();
        } catch(e) {
            console.log("Couldn't load bookmark count rate limit:", e);
        }

        for(let key of Object.keys(this._rate))
        {
            if(Number.isFinite(saved?.[key]))
                this._rate[key] = saved[key];
        }

        let { minInterval, maxInterval } = this._config;
        this._rate.interval = Math.min(Math.max(this._rate.interval, minInterval), maxInterval);

        // This should never be further away than the interval.  If it is, the system clock changed.
        if(this._rate.nextRequestAt > this._now() + this._rate.interval)
            this._rate.nextRequestAt = 0;
        return this._rate;
    }

    _saveRate()
    {
        try {
            this._rateStorage?.save(this._rate);
        } catch(e) {
            console.log("Couldn't save bookmark count rate limit:", e);
        }
    }

    // If we've stopped making requests because of errors, return the time we'll start
    // again, otherwise return null.
    get pausedUntil()
    {
        let { pausedUntil } = this._loadRate();
        return this._now() < pausedUntil? pausedUntil:null;
    }

    // If requests are temporarily delayed, return the time they'll continue, otherwise return null.
    get cooldownUntil()
    {
        let { cooldownUntil } = this._loadRate();
        return this._now() < cooldownUntil? cooldownUntil:null;
    }

    // Return the number of works that getMany would need to make requests for.
    async countUncached(works)
    {
        // If we're paused, we won't make requests for anything.
        if(this.pausedUntil != null)
            return 0;

        let missing = await this._loadCached(works, new Map());
        return missing.length;
    }

    // Get bookmark counts for a list of { illustId, createDate }.  Return a map from illust IDs
    // to counts.  Counts that aren't available are null.
    //
    // onProgress({ done, total, cooldownUntil }) is called as requests finish, and regularly while
    // we're waiting for a rate limit.
    async getMany(works, { signal=null, onProgress=() => { } }={})
    {
        let results = new Map();
        let queue = await this._loadCached(works, results);
        signal?.throwIfAborted();

        let total = works.length;
        let done = total - queue.length;
        let reportProgress = () => onProgress({ done, total, cooldownUntil: this.cooldownUntil });
        reportProgress();

        let unsaved = { };
        let save = async() =>
        {
            let data = unsaved;
            unsaved = { };
            if(Object.keys(data).length == 0)
                return;

            // This is only a cache, so keep going if it fails.
            try {
                await this._storage?.multiSet(data);
            } catch(e) {
                console.log("Couldn't save bookmark counts:", e);
            }
        };

        let runWorker = async() =>
        {
            while(queue.length > 0)
            {
                let { illustId } = queue.shift();
                let bookmarkCount = await this._fetchCount(illustId, { signal, onWait: reportProgress });
                results.set(illustId, bookmarkCount);
                if(bookmarkCount != null)
                    unsaved[illustId] = this._cache.get(illustId);

                ++done;
                reportProgress();

                // Save occasionally, so we don't lose everything if the tab is closed.
                if(Object.keys(unsaved).length >= 40)
                    await save();
            }
        };

        try {
            let workers = [];
            for(let i = 0; i < this._config.concurrency; ++i)
                workers.push(runWorker());
            await Promise.all(workers);
        } finally {
            // If a worker failed, stop the others too.
            queue = [];

            // Save what we have even if we were aborted.
            await save();
        }

        return results;
    }

    // Fill in results from caches, and return the works that still need to be requested.
    async _loadCached(works, results)
    {
        let notInMemory = [];
        for(let work of works)
        {
            let bookmarkCount = this._getKnownCount(work.illustId);
            let cached = this._cache.get(work.illustId);
            if(bookmarkCount != null)
                results.set(work.illustId, bookmarkCount);
            else if(cached != null && !this._isExpired(cached, work))
                results.set(work.illustId, cached.bookmarkCount);
            else
                notInMemory.push(work);
        }

        if(notInMemory.length == 0 || this._storage == null)
            return notInMemory;

        let stored = [];
        try {
            stored = await this._storage.multiGet(notInMemory.map(({ illustId }) => illustId));
        } catch(e) {
            console.log("Couldn't load bookmark counts:", e);
        }

        let missing = [];
        for(let [idx, work] of notInMemory.entries())
        {
            let cached = stored[idx];
            if(cached == null || this._isExpired(cached, work))
            {
                missing.push(work);
                continue;
            }

            this._cache.set(work.illustId, cached);
            results.set(work.illustId, cached.bookmarkCount);
        }
        return missing;
    }

    _isExpired({ fetchedAt }, { createDate })
    {
        let { cacheAgeFactor, minCacheTime, maxCacheTime } = this._config;
        let now = this._now();

        // The age is NaN if we don't have a valid date.
        let cacheTime = (now - Date.parse(createDate)) * cacheAgeFactor || 0;
        cacheTime = Math.min(Math.max(cacheTime, minCacheTime), maxCacheTime);
        return now - fetchedAt > cacheTime;
    }

    // Request the count for a single work.  Return null if it isn't available.
    async _fetchCount(illustId, { signal, onWait })
    {
        for(let retry = 0; retry <= this._config.maxRetries; ++retry)
        {
            if(!await this._waitForTurn({ signal, onWait }))
                return null;

            let startedAt = this._now();
            let response = null, result = null;
            try {
                response = await this._fetch(`/ajax/illust/${illustId}`, {
                    credentials: "omit",
                    headers: { Accept: "application/json" },
                    cache: "no-store",
                    signal,
                });

                if(response.ok)
                    result = await response.json();
            } catch(e) {
                // Treat network errors and bad responses like server errors.
                signal?.throwIfAborted();
                response = null;
            }

            // If the work was deleted, remember that so we don't keep asking for it.
            let status = response?.status ?? 0;
            let bookmarkCount = result?.error? null:result?.body?.bookmarkCount ?? null;
            if(bookmarkCount == null && status != 404)
            {
                // Pixiv sometimes reports errors in a successful response.  We can't tell what they are, so
                // assume the worst and slow down.
                let rateLimited = status == 429 || status == 403 || status == 200;
                let retryAfter = parseRetryAfter(response?.headers.get("Retry-After"), this._now());
                this._requestFailed({ startedAt, retry, retryAfter, rateLimited });
                continue;
            }

            this._requestSucceeded();

            this._cache.set(illustId, { bookmarkCount, fetchedAt: this._now() });
            return bookmarkCount;
        }

        return null;
    }

    // Wait until we can start a request.  Return false if we've stopped making requests.
    async _waitForTurn({ signal, onWait })
    {
        while(true)
        {
            signal?.throwIfAborted();
            if(this.pausedUntil != null)
                return false;

            let now = this._now();
            let { interval, nextRequestAt, cooldownUntil } = this._loadRate();
            let delay = Math.max(nextRequestAt, cooldownUntil) - now;
            if(delay <= 0)
            {
                this._rate.nextRequestAt = now + interval;
                this._saveRate();
                return true;
            }

            if(cooldownUntil > now)
                onWait();

            // Don't sleep for too long at once, so we notice if another request causes us to pause.
            await this._sleep(Math.min(delay, 500), { signal });
        }
    }

    _requestSucceeded()
    {
        if(this._loadRate().failuresInARow > 0)
        {
            this._rate.failuresInARow = 0;
            this._saveRate();
        }

        this._successesInARow++;
        if(this._successesInARow < this._config.recoverAfter)
            return;

        this._successesInARow = 0;
        this._rate.interval = Math.max(this._rate.interval - this._config.recoverStep, this._config.minInterval);
        this._saveRate();
    }

    _requestFailed({ startedAt, retry, retryAfter, rateLimited })
    {
        let { maxInterval, retryDelay, maxRetryDelay, maxFailures, maxCooldown } = this._config;
        let now = this._now();
        let rate = this._loadRate();

        this._successesInARow = 0;
        rate.failuresInARow++;

        // Slow down if we're being rate limited.  If several requests were running at once they'll
        // probably all fail, so ignore requests that started before the last time we did this.
        if(rateLimited && startedAt > rate.slowedDownAt)
        {
            rate.interval = Math.min(rate.interval * 2, maxInterval);
            rate.slowedDownAt = now;
        }

        // This delays all requests, not just this one.
        let delay = retryAfter ?? Math.min(retryDelay * Math.pow(2, retry), maxRetryDelay);
        delay += this._random() * 1000;
        rate.cooldownUntil = Math.max(rate.cooldownUntil, now + delay);

        // If we're already paused, this was a request that started before that.
        if(now >= rate.pausedUntil && (rate.failuresInARow >= maxFailures || delay > maxCooldown))
        {
            let { pauseTime, maxPauseTime, pauseResetTime } = this._config;
            let pausedRecently = now - rate.pausedUntil < pauseResetTime;
            rate.pauseTime = pausedRecently? Math.min(rate.pauseTime * 2, maxPauseTime):pauseTime;
            rate.pausedUntil = Math.max(rate.cooldownUntil, now + rate.pauseTime);
            rate.failuresInARow = 0;
            console.log(`Pausing bookmark count requests until ${new Date(rate.pausedUntil)}`);
        }

        this._saveRate();
    }
}
