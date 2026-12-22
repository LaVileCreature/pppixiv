// Helpers for trying again when something doesn't load.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.

// How long to wait before each new attempt.
export const defaultRetryDelays = Object.freeze([2000, 5000, 15000]);

// Call func until it returns true, waiting a bit longer each time.  func is given the number of times it's
// been called before.
//
// Return true if it succeeded, or false if we gave up or signal was aborted.
export async function retryUntilLoaded(func, { signal=null, delays=defaultRetryDelays }={})
{
    for(let attempt = 0; !signal?.aborted; ++attempt)
    {
        if(await func(attempt))
            return true;

        if(attempt >= delays.length)
            return false;

        await waitToRetry(delays[attempt], { signal });
    }

    return false;
}

// Wait before trying again.  If we were offline, stop waiting as soon as we're back.  This doesn't throw an
// exception if signal is aborted.
export function waitToRetry(ms, { signal=null }={})
{
    return new Promise((resolve) => {
        if(signal?.aborted)
        {
            resolve();
            return;
        }

        let listeners = new AbortController();
        let timer;
        let finish = () => {
            listeners.abort();
            realClearTimeout(timer);
            resolve();
        };

        timer = realSetTimeout(finish, ms);
        window.addEventListener("online", finish, { signal: listeners.signal });
        signal?.addEventListener("abort", finish, { signal: listeners.signal });
    });
}
