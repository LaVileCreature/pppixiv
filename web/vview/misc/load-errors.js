// Remember errors from loading something, so we don't keep requesting things that don't exist.
//
// Only 404s are remembered permanently.  Anything else is probably temporary, like being offline, so
// we only remember it long enough to keep several callers from all retrying at once.
export default class LoadErrors
{
    constructor({ retryAfter=5000, now=() => Date.now() }={})
    {
        this._retryAfter = retryAfter;
        this._now = now;
        this._errors = new Map();
    }

    // status is the HTTP status, or 0 if we didn't get a response.
    set(id, message, { status=0 }={})
    {
        let retryAt = status == 404? Infinity:this._now() + this._retryAfter;
        this._errors.set(id, { message, retryAt });
    }

    clear(id)
    {
        this._errors.delete(id);
    }

    // Allow trying everything again now, other than things that don't exist.  This is used when the user asks
    // us to try again.
    clearTemporary()
    {
        for(let [id, { retryAt }] of this._errors)
        {
            if(retryAt != Infinity)
                this._errors.delete(id);
        }
    }

    // Return true if we shouldn't try to load id right now.
    has(id)
    {
        let error = this._errors.get(id);
        return error != null && this._now() < error.retryAt;
    }

    // Return true if id doesn't exist.
    isMissing(id)
    {
        return this._errors.get(id)?.retryAt == Infinity;
    }

    // Return the most recent error message for id, even if it can be retried.
    getMessage(id)
    {
        return this._errors.get(id)?.message;
    }
}
