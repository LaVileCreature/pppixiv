import Widget from '/vview/widgets/widget.js';

// A small box over a viewer which says that something couldn't be loaded and lets the user try again.
//
// Unlike ViewerError, this is used when we're still displaying something, like a low-resolution image.
export default class LoadErrorBox extends Widget
{
    constructor({...options})
    {
        super({...options, template: `
            <div class=viewer-load-error role=alert hidden>
                <span class=message></span>
                <button class=retry-button>Retry</button>
            </div>
        `});

        this._onretry = null;

        this.root.querySelector(".retry-button").addEventListener("click", (e) => {
            e.preventDefault();
            this._retry();
        }, this._signal);

        // Don't let clicks on this affect the viewer, such as by zooming or pausing.
        for(let type of ["pointerdown", "click", "dblclick"])
            this.root.addEventListener(type, (e) => e.stopPropagation(), this._signal);

        // If we get our connection back, try again without being asked.
        window.addEventListener("online", () => this._retry(), this._signal);
    }

    // Show an error.  If onretry is null, trying again won't help, so don't show the button.
    show(message, { onretry=null }={})
    {
        this._onretry = onretry;
        this.root.querySelector(".message").innerText = message;
        this.root.querySelector(".retry-button").hidden = onretry == null;
        this.root.hidden = false;
    }

    hide()
    {
        this._onretry = null;
        this.root.hidden = true;
    }

    _retry()
    {
        let onretry = this._onretry;
        if(onretry == null)
            return;

        this.hide();
        onretry();
    }
}
