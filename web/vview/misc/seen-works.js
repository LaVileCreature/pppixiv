// Remember which works the user has viewed, so they can be dimmed or hidden in searches.
//
// Everything is kept in memory, so this can be checked for every thumbnail.  The list is loaded when the
// page starts and shared with other tabs.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.

const keepTime = 365*24*60*60*1000;

export default class SeenWorks extends EventTarget
{
    constructor({
        // A KeyStorage to store works in.
        storage,

        // If this returns false, don't remember anything, and don't report works as seen.
        isEnabled=() => true,

        // A BroadcastChannel to tell other tabs about changes.
        channel=null,

        now=() => Date.now(),
    })
    {
        super();

        this._storage = storage;
        this._isEnabled = isEnabled;
        this._channel = channel;
        this._now = now;

        // illustId -> the last time it was viewed
        this._works = new Map();

        this._channel?.addEventListener("message", ({ data }) => this._apply(data));

        // This resolves once we've loaded the list.
        this.loaded = this._load();
    }

    async _load()
    {
        try {
            let oldest = this._now() - keepTime;
            let works = await this._storage.getAll();
            let foundOld = false;
            for(let [illustId, seenAt] of works)
            {
                if(!(seenAt >= oldest))
                    foundOld = true;

                // Don't replace works that were added while we were loading.
                else if(!this._works.has(illustId))
                    this._works.set(illustId, seenAt);
            }

            if(foundOld)
                await this._storage.deleteMatching((seenAt) => !(seenAt >= oldest));
        } catch(e) {
            console.log("Couldn't load seen works:", e);
        }

        this.dispatchEvent(new Event("changed"));
    }

    // Update our list.  This is also used for changes made by other tabs.
    _apply({ illustId=null, seenAt=null })
    {
        if(illustId == null)
            this._works.clear();
        else
            this._works.set(illustId, seenAt);

        let e = new Event("changed");
        e.illustId = illustId;
        this.dispatchEvent(e);
    }

    has(illustId)
    {
        return this._isEnabled() && this._works.has(illustId);
    }

    get size() { return this._works.size; }

    async add(illustId)
    {
        if(!this._isEnabled())
            return;

        let change = { illustId, seenAt: this._now() };
        this._apply(change);
        this._channel?.postMessage(change);

        try {
            await this._storage.multiSet({ [illustId]: change.seenAt });
        } catch(e) {
            console.log("Couldn't save seen work:", e);
        }
    }

    // Forget everything.
    async clear()
    {
        this._apply({});
        this._channel?.postMessage({});
        await this._storage.clear();
    }
}
