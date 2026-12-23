// The setting for file names of downloads, with a preview.
import Widget from '/vview/widgets/widget.js';
import { defaultFilenameFormat, filenameFields, getDownloadFilename, getUnknownFields } from '/vview/misc/download-filename.js';
import { helpers } from '/vview/misc/helpers.js';

const example = {
    title: "Title", artist: "Artist", artist_id: "1234", id: "98765432", page: null,
    date: "2026-01-31", tags: "tag1 tag2", original: "98765432_p0",
};

export default class DownloadFilenameSetting extends Widget
{
    constructor({...options})
    {
        super({ ...options, template: `
            <div class=download-filename-setting>
                <label>
                    <span>Download file names</span>
                    <input type=text spellcheck=false autocomplete=off>
                </label>
                <div class=fields></div>
                <div class=preview role=status></div>
            </div>
        `});

        this._input = this.querySelector("input");
        this._input.value = ppixiv.settings.get("download_filename");
        this._input.addEventListener("input", () => this._changed());

        // Don't let global hotkeys see what's typed here.
        helpers.inputHandler(this._input, () => this._input.blur());

        let fields = this.querySelector(".fields");
        for(let [name, description] of Object.entries(filenameFields))
        {
            let button = helpers.createBoxLink({ label: `{${name}}`, popup: description, classes: ["clickable"], asElement: true });
            button.addEventListener("click", (e) => {
                e.preventDefault();
                this._insert(`{${name}}`);
            });
            fields.appendChild(button);
        }

        this._resetButton = helpers.createBoxLink({ label: "Reset", classes: ["clickable", "reset-button"], asElement: true });
        this._resetButton.addEventListener("click", (e) => {
            e.preventDefault();
            this._input.value = defaultFilenameFormat;
            this._changed();
        });
        fields.appendChild(this._resetButton);

        this.refresh();
    }

    // Insert text where the cursor is.
    _insert(text)
    {
        let { selectionStart, selectionEnd } = this._input;
        this._input.setRangeText(text, selectionStart, selectionEnd, "end");
        this._input.focus();
        this._changed();
    }

    _changed()
    {
        // Use the default if this is empty.
        ppixiv.settings.set("download_filename", this._input.value.trim() || defaultFilenameFormat);
        this.refresh();
    }

    refresh()
    {
        let format = ppixiv.settings.get("download_filename");
        let unknown = getUnknownFields(format);
        let lines = [`${getDownloadFilename(format, example)}.jpg`];
        if(format.includes("{page}") || format.includes("{original}"))
            lines.push(`${getDownloadFilename(format, { ...example, page: 2, original: "98765432_p1" })}.jpg`);

        let preview = this.querySelector(".preview");
        preview.innerText = unknown.length > 0? `There's nothing called {${unknown[0]}}`:lines.join("\n");
        helpers.html.setClass(preview, "error", unknown.length > 0);
        this._resetButton.hidden = format == defaultFilenameFormat;
    }
}
