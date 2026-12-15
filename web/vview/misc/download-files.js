// Download several files, a few at a time.
//
// Files that fail are retried a couple times.  If some still fail, the others are still downloaded, so only
// the missing ones are needed if the user tries again.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.

// Fill in each null entry in results with download(index).  onProgress({ done, total }) is called after each
// file.  Return a list of { index, error } for files that couldn't be downloaded.
export async function downloadFiles(results, {
    download,
    onProgress=() => { },
    concurrency=3,

    // How long to wait before each retry.
    retryDelays=[2000, 5000],

    // Give up on the rest if this many files fail, since it probably isn't going to work.
    maxFailures=3,

    sleep,
})
{
    let remaining = [...results.keys()].filter((index) => results[index] == null);
    let failed = [];
    let reportProgress = () => onProgress({
        done: results.filter((result) => result != null).length,
        total: results.length,
    });

    let downloadWithRetries = async(index) =>
    {
        for(let retry = 0; ; ++retry)
        {
            try {
                return await download(index);
            } catch(error) {
                if(retry == retryDelays.length || failed.length >= maxFailures)
                    throw error;
            }
            await sleep(retryDelays[retry]);
        }
    };

    let runWorker = async() =>
    {
        while(remaining.length > 0 && failed.length < maxFailures)
        {
            let index = remaining.shift();
            try {
                results[index] = await downloadWithRetries(index);
                reportProgress();
            } catch(error) {
                failed.push({ index, error });
            }
        }
    };

    reportProgress();
    await Promise.all(Array.from({ length: concurrency }, runWorker));

    // Include files that we didn't try because we gave up.
    let error = failed[0]?.error;
    for(let index of remaining)
        failed.push({ index, error });

    return failed.sort((lhs, rhs) => lhs.index - rhs.index);
}
