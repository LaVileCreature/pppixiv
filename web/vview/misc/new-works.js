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

//
// Some lists are part of a broader one, like a search with filters and the same search without them.  When the
// user looks at one, they've also seen the newest works in the other, so most functions take an optional
// broaderKey.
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

    // Return the visits to a list and the broader one, if there are any.
    async _getVisits(key, broaderKey)
    {
        let visits = [await this._get(key), broaderKey != null? await this._get(broaderKey):null];
        return visits.filter((visit) => visit != null);
    }

    // Return the newest work from before the current visit.  Works with higher IDs are new.  Return null if
    // this is the first visit.
    async getBaseline(key, { broaderKey=null }={})
    {
        let baselines = (await this._getVisits(key, broaderKey)).map(({ visitedAt, baseline, newest }) => {
            let sameVisit = this._now() - visitedAt < visitTime;
            return sameVisit? baseline:newest;
        }).filter((baseline) => baseline != null);
        return baselines.length > 0? Math.max(...baselines):null;
    }

    // The user is viewing the newest works in a list.  Return the same thing as getBaseline.
    async visit(key, illustIds, { broaderKey=null }={})
    {
        let baseline = await this.getBaseline(key, { broaderKey });
        let visit = await this._get(key);
        let newest = Math.max(getNewest(illustIds), visit?.newest ?? 0);
        if(newest > 0)
            await this._set(key, { newest, baseline, visitedAt: this._now() });
        return baseline;
    }

    // Count works that have been posted since the last visit, without counting this as one.  If the list hasn't
    // been visited, start counting from now on.  illustIds is the first page of the list, and isLastPage is true
    // if there aren't any others.
    //
    // Return the same thing as getCount.
    async check(key, illustIds, { broaderKey=null, isLastPage=false }={})
    {
        let visits = await this._getVisits(key, broaderKey);
        let newest = getNewest(illustIds);
        if(visits.length == 0)
        {
            visits = [{ newest }];
            await this._set(key, { newest, baseline: newest, visitedAt: this._now() });
        }

        let lastSeen = Math.max(...visits.map((visit) => visit.newest));
        let count = illustIds.filter((illustId) => parseInt(illustId) > lastSeen).length;

        // If the whole page is new, there may be more.
        let hasMore = count > 0 && count == illustIds.length && !isLastPage;
        await this._set(getCountKey(key), { count, hasMore, newest, visitedAt: this._now() });
        return { count, hasMore, checkedAt: this._now() };
    }

    // Return the result of the last check as { count, hasMore, checkedAt }, or null if there wasn't one.
    async getCount(key, { broaderKey=null }={})
    {
        let check = await this._get(getCountKey(key));
        if(check == null)
            return null;

        // Nothing is new if the user looked at the list since then.
        let { count, hasMore, newest, visitedAt: checkedAt } = check;
        let visits = await this._getVisits(key, broaderKey);
        if(visits.some((visit) => visit.newest >= newest))
            return { count: 0, hasMore: false, checkedAt };
        return { count, hasMore, checkedAt };
    }
}

function getCountKey(key)
{
    return `count/${key}`;
}

// Return the key for a search without any filters.  For searches with filters, see getNewWorksKeys.
export function getSearchKey(tags)
{
    return "search/" + tags.trim().replace(/[\s　]+/g, " ").toLowerCase();
}
