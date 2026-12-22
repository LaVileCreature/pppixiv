// A version of helpers.other.sleep that keeps working while the tab is in the background.
//
// Browsers only run timers once per second in background tabs, and after a few minutes only once per minute.
// That's usually fine, but requests that are paced with timers would almost stop.  Timers in workers don't
// have this limit.

let _worker = null;
let _waiting = new Map();
let _nextId = 0;

// Call func after a delay using a worker.  This can fail silently if the page doesn't allow workers.
function setWorkerTimeout(func, ms)
{
    let id = _nextId++;
    _waiting.set(id, func);
    try {
        if(_worker == null)
        {
            let script = `onmessage = ({ data: { id, ms } }) => setTimeout(() => postMessage(id), ms);`;
            let url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
            _worker = new Worker(url);
            _worker.onmessage = ({ data }) => {
                let func = _waiting.get(data);
                _waiting.delete(data);
                func?.();
            };
        }
        _worker.postMessage({ id, ms });
    } catch(e) {
        console.log("Couldn't start a background timer:", e);
    }
    return id;
}

// Wait for a number of milliseconds.  If signal is aborted, throw its reason.
export function backgroundSleep(ms, { signal=null }={})
{
    return new Promise((accept, reject) => {
        let timeout = null, workerTimeout = null;
        let finish = () => {
            (window.realClearTimeout ?? clearTimeout)(timeout);
            _waiting.delete(workerTimeout);
            signal?.removeEventListener("abort", finish);
            if(signal?.aborted)
                reject(signal.reason);
            else
                accept();
        };

        if(signal?.aborted)
        {
            reject(signal.reason);
            return;
        }

        signal?.addEventListener("abort", finish, { once: true });

        // Use a regular timer too, in case the worker doesn't work.
        timeout = (window.realSetTimeout ?? setTimeout)(finish, ms);
        if(document.hidden)
            workerTimeout = setWorkerTimeout(finish, ms);
    });
}
