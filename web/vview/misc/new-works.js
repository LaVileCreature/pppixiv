// Remember the newest work the user has seen in a list, so works posted since then can be marked the next time
// they look at it.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.

// If the user comes back sooner than this, it's still the same visit.  This way, reloading the page doesn't
// clear the marks.
const visitTime = 30*60*1000;

// Forget lists that haven't been visited for this long.
const keepTime = 365*24*60*60*1000;

// Illust IDs increase over time.
function getNewest(illustIds)
{
    return Math.max(0, ...illustIds.map((illustId) => parseInt(illustId) || 0));
}

export default class NewWorks
{
    constructor({
        // A KeyStorage to store visits in.
        storage,

        now=() => Date.now(),
    })
    {
        this._storage = storage;
        this._now = now;
    }

    async _get(key)
    {
        try {
            return await this._storage.get(key) ?? null;
        } catch(e) {
            console.log("Couldn't load the last visit:", e);
            return null;
        }
    }

    async _set(key, visit)
    {
        try {
            await this._storage.set(key, visit);
            if(this._pruned)
                return;

            this._pruned = true;
            let oldest = this._now() - keepTime;
            await this._storage.deleteMatching(({ visitedAt }) => !(visitedAt >= oldest));
        } catch(e) {
            console.log("Couldn't save the last visit:", e);
        }
    }

    // Return all visits by key, for backups.
    async export()
    {
        return Object.fromEntries(await this._storage.getAll());
    }

    // Import visits from export().  If we already have one, keep the latest.
    async import(visits)
    {
        let existing = await this._storage.getAll();
        let isNewer = ([key, { visitedAt }]) => !(existing.get(key)?.visitedAt >= visitedAt);
        await this._storage.multiSet(Object.fromEntries(Object.entries(visits).filter(isNewer)));
    }

    // Return the newest work from before the current visit.  Works with higher IDs are new.  Return null if
    // this is the first visit.
    async getBaseline(key)
    {
        let visit = await this._get(key);
        if(visit == null)
            return null;

        let sameVisit = this._now() - visit.visitedAt < visitTime;
        return sameVisit? visit.baseline:visit.newest;
    }

    // The user is viewing the newest works in a list.  Return the same thing as getBaseline.
    async visit(key, illustIds)
    {
        let baseline = await this.getBaseline(key);
        let visit = await this._get(key);
        let newest = Math.max(getNewest(illustIds), visit?.newest ?? 0);
        if(newest > 0)
            await this._set(key, { newest, baseline, visitedAt: this._now() });
        return baseline;
    }

    // Return how many works have been posted since the last visit, without counting this as one.  Return null
    // if the list hasn't been visited.
    async countNew(key, illustIds)
    {
        let visit = await this._get(key);
        if(visit == null)
            return null;
        return illustIds.filter((illustId) => parseInt(illustId) > visit.newest).length;
    }
}

// Return the key for a search.  This is only the tags, so changing filters doesn't start over.
export function getSearchKey(tags)
{
    return "search/" + tags.trim().replace(/[\s　]+/g, " ").toLowerCase();
}
