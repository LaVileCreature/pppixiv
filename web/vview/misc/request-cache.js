// Remember responses for a short time, so the same request doesn't have to be made again.
//
// If a request is already running, it's shared.  It's only aborted if everything waiting for it
// is aborted.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.

export default class RequestCache
{
    constructor({
        // How long to remember responses for, in milliseconds.
        cacheTime=5*60*1000,

        // The number of responses to remember.
        maxEntries=60,

        // Return true if a response can be remembered.
        isValid=() => true,

        now=() => Date.now(),
    }={})
    {
        this._cacheTime = cacheTime;
        this._maxEntries = maxEntries;
        this._isValid = isValid;
        this._now = now;

        // key -> { promise, abort, waiting, finished, expiresAt }
        this._entries = new Map();
    }

    // Forget all responses.  Requests that are still running aren't affected.
    clear()
    {
        this._entries.clear();
    }

    // Return { response, cached }.  If we don't have a response for key, call load({ signal }) to get it.
    // If reload is true, always call load.
    //
    // response is a copy, so the caller can modify it.  cached is true if it isn't from a new request.
    async get(key, load, { signal=null, reload=false }={})
    {
        signal?.throwIfAborted();

        let entry = this._entries.get(key);
        let cached = entry != null && !reload && this._now() < entry.expiresAt;
        if(!cached)
            entry = this._start(key, load);

        let response = await this._wait(key, entry, { signal });
        return { response: structuredClone(response), cached };
    }

    _start(key, load)
    {
        let abort = new AbortController();
        let entry = { promise: null, abort, waiting: 0, finished: false, expiresAt: Infinity };

        // Put this at the end, so the first entries are always the oldest.
        this._entries.delete(key);
        this._entries.set(key, entry);
        while(this._entries.size > this._maxEntries)
            this._entries.delete(this._entries.keys().next().value);

        entry.promise = (async() => {
            let valid = false;
            try {
                let response = await load({ signal: abort.signal });
                valid = this._isValid(response);
                return response;
            } finally {
                entry.finished = true;
                entry.expiresAt = this._now() + this._cacheTime;
                if(!valid)
                    this._remove(key, entry);
            }
        })();

        // If everything waiting for this is aborted, nothing else will handle errors.
        entry.promise.catch(() => { });
        return entry;
    }

    // Wait for a request to finish, or for signal to be aborted.
    async _wait(key, entry, { signal })
    {
        let onabort = null;
        entry.waiting++;
        try {
            return await new Promise((accept, reject) => {
                entry.promise.then(accept, reject);

                onabort = () => reject(signal.reason);
                signal?.addEventListener("abort", onabort);
            });
        } finally {
            signal?.removeEventListener("abort", onabort);

            // If nothing is waiting for this request anymore, stop it.
            if(--entry.waiting == 0 && !entry.finished)
            {
                this._remove(key, entry);
                entry.abort.abort();
            }
        }
    }

    _remove(key, entry)
    {
        if(this._entries.get(key) == entry)
            this._entries.delete(key);
    }
}
