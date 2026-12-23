// Inputs for search filter dropdowns, for values that aren't in their lists.

import Widget from '/vview/widgets/widget.js';
import { DropdownBoxOpener } from '/vview/widgets/dropdown.js';
import { helpers } from '/vview/misc/helpers.js';

class CustomFilterWidget extends Widget
{
    constructor({
        dataSource,

        // The inputs, as HTML.
        inputs,
        ...options
    })
    {
        super({ ...options, template: `
            <div class="custom-filter keep-menu-open">
                ${ inputs }
                ${ helpers.createBoxLink({ label: "Apply", classes: ["apply-button"] }) }
            </div>
        `});

        this._dataSource = dataSource;
        for(let input of this.root.querySelectorAll("input"))
        {
            helpers.inputHandler(input, () => this._apply());

            // Global hotkeys ignore inputs, so close the dropdown ourself.
            input.addEventListener("keydown", (e) => {
                if(e.key == "Escape" && !helpers.isComposing(e) && DropdownBoxOpener.closeTopmost())
                {
                    e.preventDefault();
                    e.stopPropagation();
                }
            });
        }
        this.querySelector(".apply-button").addEventListener("click", () => this._apply());
    }

    // The subclass returns the fields to set in the search URL.  See DataSource.setItem.
    getFields() { throw new Error("Not implemented"); }

    _apply()
    {
        let { args } = this._dataSource.setItemInUrl(new helpers.args(this._dataSource.url), { fields: this.getFields() });
        helpers.navigate(args);
    }
}

// Enter any minimum number of bookmarks.
export class MinBookmarksInput extends CustomFilterWidget
{
    constructor({ ...options })
    {
        super({ ...options, inputs: `
            <label>At least <input type=number class=min-bookmarks min=0 step=1 placeholder=0></label>
        `});

        this._input = this.querySelector(".min-bookmarks");
        this._input.value = this._dataSource.url.searchParams.get("blt") ?? "";
    }

    getFields()
    {
        let count = Math.max(Math.floor(this._input.valueAsNumber) || 0, 0);
        return { blt: count > 0? count:null, bgt: null };
    }

    static getLabel(dataSource)
    {
        let { searchParams } = dataSource.url;
        return helpers.strings.formatCountRange(searchParams.get("blt"), searchParams.get("bgt"));
    }
}

// Enter any range of dates.  Either side can be left empty.
export class DateRangeInput extends CustomFilterWidget
{
    constructor({ ...options })
    {
        super({ ...options, inputs: `
            <label>From <input type=date class=start-date></label>
            <label>to <input type=date class=end-date></label>
        `});

        let { searchParams } = this._dataSource.url;
        this._start = this.querySelector(".start-date");
        this._end = this.querySelector(".end-date");
        this._start.value = searchParams.get("scd") ?? "";
        this._end.value = searchParams.get("ecd") ?? "";
    }

    getFields()
    {
        let start = this._start.value, end = this._end.value;
        if(start && end && start > end)
            [start, end] = [end, start];
        return { scd: start || null, ecd: end || null };
    }

    static getLabel(dataSource)
    {
        let { searchParams } = dataSource.url;
        return helpers.strings.formatDateRange(searchParams.get("scd"), searchParams.get("ecd"));
    }
}
