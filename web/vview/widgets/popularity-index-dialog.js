// A dialog to create and manage popularity indexes.  See popularity-indexes.js.
import Widget from '/vview/widgets/widget.js';
import DialogWidget from '/vview/widgets/dialog.js';
import { ConfirmPrompt } from '/vview/widgets/prompts.js';
import { getIndexSearchUrl, maxIndexedWorks } from '/vview/sites/pixiv/popularity-indexes.js';
import { getPixivDay } from '/vview/misc/popularity-index.js';
import { helpers } from '/vview/misc/helpers.js';

const dayTime = 24*60*60*1000;

// The choices for how far back to look, in days.
const periods = [
    { name: "all", label: "All time" },
    { name: "week", label: "Last week", days: 7 },
    { name: "month", label: "Last month", days: 31 },
    { name: "quarter", label: "Last 3 months", days: 92 },
    { name: "year", label: "Last year", days: 366 },
    { name: "custom", label: "Choose dates" },
];

const minBookmarkChoices = [50, 100, 500, 1000, 5000, 10000];

// Return a duration like "5 minutes".
function formatDuration(seconds)
{
    let format = (count, unit) => `${count.toLocaleString()} ${unit}${count == 1? "":"s"}`;
    let minutes = Math.ceil(seconds / 60);
    if(minutes < 60)
        return format(Math.max(minutes, 1), "minute");
    if(minutes < 60*48)
    {
        let hours = Math.round(minutes / 30) / 2;
        return format(hours, "hour");
    }
    return format(Math.round(minutes / 60 / 24), "day");
}

function formatSize(bytes)
{
    let megabytes = bytes / 1000000;
    return megabytes < 1000? `${Math.max(Math.round(megabytes), 1)} MB`:`${(megabytes / 1000).toFixed(1)} GB`;
}

// Format a YYYY-MM-DD date without changing its time zone.
function formatDay(day)
{
    return new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function getIndexDescription({ start, end, minBookmarks, everyWork })
{
    let period = "All time";
    if(start && end)
        period = `${formatDay(start)} – ${formatDay(end)}`;
    else if(start)
        period = `Since ${formatDay(start)}`;
    else if(end)
        period = `Until ${formatDay(end)}`;

    return `${period}, ${everyWork? "every work":`${minBookmarks.toLocaleString()}+ bookmarks`}`;
}

export default class PopularityIndexDialog extends DialogWidget
{
    constructor({
        // The search the user is viewing, if any, which is used as the default for new indexes.
        searchUrl=null,
        ...options
    }={})
    {
        super({
            ...options,
            dialogClass: "popularity-index-dialog",
            header: "Popularity indexes",
            template: `
                <div class=explanation>
                    An index counts bookmarks ahead of time, so <b>Popular</b> can show works right away.  It's
                    also used by searches that add tags or filters to it.  It's created and updated in the
                    background while any Pixiv tab is open, and continues later if you close them.
                </div>

                <div class=new-index>
                    <label>
                        <span>Tags</span>
                        <input class=tags placeholder="Any tag" autocomplete=off spellcheck=false>
                    </label>
                    <label>
                        <span>Time</span>
                        <select class=period></select>
                    </label>
                    <div class=dates hidden>
                        <input class=start type=date aria-label="First day">
                        <span>to</span>
                        <input class=end type=date aria-label="Last day">
                    </div>
                    <label>
                        <span>Works</span>
                        <select class=works></select>
                    </label>
                    <div class=create-row>
                        <span class=estimate role=status></span>
                        ${ helpers.createBoxLink({ label: "Create index", icon: "mat:add", classes: ["create-button"] }) }
                    </div>
                </div>

                <div class=indexes></div>
            `,
        });

        this._searchUrl = new URL(searchUrl ?? getIndexSearchUrl({ }));
        this._estimate = null;
        this._estimateAbort = null;
        this._rows = new Map();

        this._tags = this.querySelector(".tags");
        this._period = this.querySelector(".period");
        this._start = this.querySelector(".start");
        this._end = this.querySelector(".end");
        this._works = this.querySelector(".works");
        this._createButton = this.querySelector(".create-button");

        for(let { name, label } of periods)
            this._period.add(new Option(label, name));
        for(let count of minBookmarkChoices)
            this._works.add(new Option(`Tagged as popular, ${count.toLocaleString()}+ bookmarks`, count));
        this._works.add(new Option("Every work (slow)", "every"));

        this._setDefaults();

        for(let input of [this._tags, this._period, this._start, this._end, this._works])
            input.addEventListener("input", () => this._formChanged(), this._signal);
        this._createButton.addEventListener("click", (e) => {
            e.preventDefault();
            this._create();
        }, this._signal);

        this._formChanged({ delay: 0 });

        // Refresh regularly, since indexes can be created by another tab.
        this._refreshIndexes();
        let timer = realSetInterval(() => this._refreshIndexes(), 1000);
        this.shutdownSignal.addEventListener("abort", () => {
            realClearInterval(timer);
            this._estimateAbort?.abort();
        });
    }

    // Fill in the form with the user's search.
    _setDefaults()
    {
        let { searchParams } = this._searchUrl;
        let tags = searchParams.get("q") ?? "";
        let start = searchParams.get("scd") ?? "", end = searchParams.get("ecd") ?? "";
        let minBookmarks = parseInt(searchParams.get("blt")) || 500;

        this._tags.value = tags;
        this._start.value = start;

        // The time filters end tomorrow, which is the same as not having an end.
        this._end.value = end > getPixivDay(new Date().toISOString())? "":end;
        this._period.value = start || end? "custom":tags? "all":"month";

        // Use the highest choice that includes everything in the search.
        this._works.value = minBookmarkChoices.findLast((count) => count <= minBookmarks) ?? minBookmarkChoices[0];
    }

    // Return the index that's described by the form, or { error } if something is wrong with it.
    _getIndex()
    {
        let tags = this._tags.value.trim();
        let period = periods.find(({ name }) => name == this._period.value);
        let start = null, end = null;
        if(period.name == "custom")
        {
            start = this._start.value || null;
            end = this._end.value || null;
            if(start && end && start > end)
                return { error: "The first day is after the last day." };
        }
        else if(period.days)
            start = getPixivDay(new Date(Date.now() - period.days*dayTime).toISOString());

        let everyWork = this._works.value == "every";
        if(everyWork && tags == "")
            return { error: "Pixiv can't list every work without a tag." };
        if(tags != "" && tags.split(/\s+/).every((tag) => tag.startsWith("-")))
            return { error: "Enter a tag that isn't excluded." };
        if(/\d+users入り/.test(tags) && !everyWork)
            return { error: "This search already has a users入り tag.  Choose \"Every work\" to index it." };

        return { index: { tags, start, end, everyWork, minBookmarks: everyWork? 0:parseInt(this._works.value) } };
    }

    // Find out how big the index would be.
    async _formChanged({ delay=700 }={})
    {
        this.querySelector(".dates").hidden = this._period.value != "custom";

        this._estimateAbort?.abort();
        let abort = this._estimateAbort = new AbortController();
        let { signal } = abort;

        this._estimate = null;
        let { index, error } = this._getIndex();
        this._showEstimate(error ?? "Checking the size...", { error: error != null });
        if(error)
            return;

        try {
            // Don't check while the user is typing.
            await helpers.other.sleep(delay, { signal });
            let estimate = await ppixiv.popularityIndexes.estimate(index, { signal });
            if(signal.aborted)
                return;

            let { works, seconds, bytes } = estimate;
            if(works == 0)
                this._showEstimate("No works found.", { error: true });
            else if(works > maxIndexedWorks)
            {
                this._showEstimate(`Too many works (${works.toLocaleString()}, and the limit is ${maxIndexedWorks.toLocaleString()}).  ` +
                    "Choose a shorter time or more bookmarks.", { error: true });
            }
            else
            {
                this._estimate = { index, ...estimate };
                this._showEstimate(`About ${works.toLocaleString()} works, ${formatDuration(seconds)}, ${formatSize(bytes)} to download`);
            }
        } catch(e) {
            if(!signal.aborted)
                this._showEstimate(`Couldn't check the size: ${e.message ?? e}`, { error: true });
        }
    }

    _showEstimate(text, { error=false }={})
    {
        let node = this.querySelector(".estimate");
        node.textContent = text;
        helpers.html.setClass(node, "error", error);
        helpers.html.setClass(this._createButton, "disabled", this._estimate == null);
    }

    async _create()
    {
        if(this._estimate == null)
            return;

        // Don't create it twice if the button is clicked again.
        let estimate = this._estimate, { index, totals } = estimate;
        let { signal } = this._estimateAbort;
        this._estimate = null;
        this._showEstimate("Added below.");
        try {
            await ppixiv.popularityIndexes.add(index, { totals });
        } catch(e) {
            console.error("Couldn't add a popularity index:", e);

            // Let the user try again, unless they've changed something since.
            if(signal.aborted)
                return;

            this._estimate = estimate;
            this._showEstimate(`Couldn't create the index: ${e.message ?? e}`, { error: true });
            return;
        }
        await this._refreshIndexes();
    }

    async _refreshIndexes()
    {
        if(this._refreshing)
            return;

        this._refreshing = true;
        try {
            let indexes = await ppixiv.popularityIndexes.getAll();
            if(this.hasShutdown)
                return;

            // Show the newest first.  Rows are kept, so buttons don't change while they're being clicked.
            let ids = new Set(indexes.map(({ index }) => index.id));
            for(let [id, row] of this._rows)
            {
                if(!ids.has(id))
                {
                    row.shutdown();
                    this._rows.delete(id);
                }
            }

            for(let entry of indexes)
            {
                let row = this._rows.get(entry.index.id);
                if(row == null)
                {
                    row = new IndexRow({
                        container: this.querySelector(".indexes"),
                        containerPosition: "afterbegin",
                        index: entry.index,

                        // Indexes have works for all ages.  Keep the filter the user is using.
                        ages: this._searchUrl.searchParams.get("mode"),
                    });
                    this._rows.set(entry.index.id, row);
                }
                row.update(entry);
            }
        } finally {
            this._refreshing = false;
        }
    }
}

// An index in the list.
class IndexRow extends Widget
{
    constructor({ index, ages, ...options })
    {
        super({
            ...options,
            template: `
                <div class=index>
                    <div class=name>
                        <span class=index-tags></span>
                        <span class=description></span>
                    </div>
                    <div class=buttons>
                        ${ helpers.createBoxLink({ label: "Show", popup: "Show these works, most popular first", classes: ["show-button"] }) }
                        ${ helpers.createBoxLink({ label: "Pause", classes: ["toggle-button"] }) }
                        ${ helpers.createBoxLink({ label: "Delete", classes: ["delete-button"] }) }
                    </div>
                    <progress max=1></progress>
                    <div class=status></div>
                    <label class=auto-update>
                        <span>Update automatically</span>
                        <select>
                            <option value="">Off</option>
                            <option value=daily>Daily</option>
                            <option value=weekly>Weekly</option>
                        </select>
                    </label>
                </div>
            `,
        });

        this._index = index;
        this.querySelector(".index-tags").textContent = index.tags || "Any tag";
        this.querySelector(".description").textContent = getIndexDescription(index);

        let url = getIndexSearchUrl(index);
        if(!index.everyWork && index.minBookmarks >= 100)
            url.searchParams.set("blt", index.minBookmarks);
        if(ages)
            url.searchParams.set("mode", ages);
        url.hash = "#ppixiv?popsort=hybrid";
        this.querySelector(".show-button").href = url;

        // This can fail if there's no space left.
        let onerror = (e) => {
            console.error("Couldn't change a popularity index:", e);
            ppixiv.message.show(`Couldn't change the index: ${e.message ?? e}`);
        };

        this.querySelector(".toggle-button").addEventListener("click", (e) => {
            e.preventDefault();
            this._toggle().catch(onerror);
        });
        this.querySelector(".delete-button").addEventListener("click", (e) => {
            e.preventDefault();
            this._delete().catch(onerror);
        });

        this._autoUpdate = this.querySelector(".auto-update select");
        this._autoUpdate.addEventListener("change", () => {
            ppixiv.popularityIndexes.setAutoUpdate(this._index.id, this._autoUpdate.value || null).catch(onerror);
        });
    }

    update({ index, progress, status, active })
    {
        this._index = index;
        this._workCount = status?.workCount ?? progress.workCount;

        // Don't change this while the user is choosing something.
        if(document.activeElement != this._autoUpdate)
            this._autoUpdate.value = index.autoUpdate ?? "";

        let { state } = index;
        let isUpdate = progress.finishedAt != null;
        let label = state == "running"? "Pause":state == "paused"? "Resume":"Update";
        this.querySelector(".toggle-button .label").textContent = label;

        // If another tab is creating this, we only have what it's saved.
        let seen = status?.seen, total = status?.total;
        if(status == null && !isUpdate)
        {
            let { sources } = progress;
            seen = sources.reduce((sum, source) => sum + source.seen, 0);
            if(sources.every((source) => source.total != null))
                total = sources.reduce((sum, source) => sum + (source.finished? source.seen:source.total), 0);
        }

        let bar = this.querySelector("progress");
        bar.hidden = state == "finished";
        if(total > 0)
            bar.value = Math.min(seen / total, 1);
        else if(state == "running")
            bar.removeAttribute("value");
        else
            bar.value = isUpdate? 1:0;

        this.querySelector(".status").textContent = this._getStatusText({ index, progress, status, seen, total, active });
        helpers.html.setClass(this.querySelector(".status"), "error", index.error != null);
    }

    _getStatusText({ index, progress, status, seen, total, active })
    {
        let works = `${this._workCount.toLocaleString()} work${this._workCount == 1? "":"s"}`;
        if(index.state == "finished")
            return `${works}, updated ${new Date(progress.finishedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
        if(index.error)
            return `Stopped at ${works}: ${index.error}`;
        if(index.state == "paused")
            return `Paused at ${works}`;
        if(!active)
            return "Waiting for another index";
        if(status?.pausedUntil != null)
            return `Pixiv is limiting requests.  Continuing at ${new Date(status.pausedUntil).toLocaleTimeString()}.`;

        if(status?.waiting)
            return `Waiting for the works you're viewing to be sorted (${works})`;

        let timeLeft = status?.timeLeft != null? `, ${formatDuration(status.timeLeft / 1000)} left`:"";
        if(status?.recounting)
            return `Counting older works again: ${seen.toLocaleString()} of ${total.toLocaleString()}${timeLeft}`;
        if(progress.updating)
            return `Looking for new works (${works})`;
        if(total == null)
            return "Checking the size...";
        return `Counted ${seen.toLocaleString()} of about ${total.toLocaleString()}${timeLeft}`;
    }

    async _toggle()
    {
        let { id, state } = this._index;
        if(state == "running")
            await ppixiv.popularityIndexes.pause(id);
        else if(state == "paused")
            await ppixiv.popularityIndexes.resume(id);
        else
            await ppixiv.popularityIndexes.update(id);
    }

    async _delete()
    {
        // Don't ask if there's nothing to lose.
        if(this._workCount > 0)
        {
            let result = await ConfirmPrompt.prompt({
                header: "Delete this index?",
                text: `${this._index.tags || "Any tag"}: ${this._workCount.toLocaleString()} counted works`,
                yes: "Delete",
                no: "Cancel",
            });
            if(!result)
                return;
        }
        await ppixiv.popularityIndexes.remove(this._index.id);
    }
}
