import Widget from '/vview/widgets/widget.js';

// Display messages in the popup widget.  This is a singleton.
export default class MessageWidget extends Widget
{
    constructor(options)
    {
        super({...options, template: `
            <div class=hover-message>
                <div class=message role=status></div>
            </div>`,
        });

        this.timer = null;

        // The message that's currently visible, or null.
        this.currentMessage = null;

        // Dismiss messages when changing screens.
        window.addEventListener("screenchanged", (e) => this.hide(), this._signal);
    }

    // Show a message.  If timeout is null, show it until it's replaced or hide is called.
    show(message, { timeout=3000 }={})
    {
        console.assert(message != null);
        console.log(message);

        this.clearTimer();

        this.currentMessage = message;
        this.root.querySelector(".message").textContent = message;

        this.root.classList.add("show");
        this.root.classList.remove("centered");
        if(timeout != null)
            this.timer = realSetTimeout(() => this.hide(), timeout);
    }

    clearTimer()
    {
        if(this.timer != null)
        {
            realClearTimeout(this.timer);
            this.timer = null;
        }
    }

    hide()
    {
        this.clearTimer();
        this.currentMessage = null;
        this.root.classList.remove("show");
    }
}

// Show the progress of something that takes a while.  This stays visible until hide() is called, but
// doesn't replace other messages that are shown in the meantime.
export class ProgressMessage
{
    constructor()
    {
        this._message = null;
    }

    show(message)
    {
        let { currentMessage } = ppixiv.message;
        if(message == currentMessage || (currentMessage != null && currentMessage != this._message))
            return;

        this._message = message;
        ppixiv.message.show(message, { timeout: null });
    }

    hide()
    {
        if(this._message != null && ppixiv.message.currentMessage == this._message)
            ppixiv.message.hide();
        this._message = null;
    }
}
