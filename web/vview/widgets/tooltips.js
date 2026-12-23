// Tooltips for elements with .popup and data-popup.
//
// There's only one tooltip, which is on top of everything else and is always inside the window.

import KeyboardFocus from '/vview/misc/keyboard-focus.js';

// Wait this long before showing a tooltip.
const showDelay = 400;

// If a tooltip was visible this recently, show the next one immediately.
const skipDelayTime = 300;

export default class Tooltips
{
    constructor()
    {
        this._target = null;
        this._timer = null;
        this._hiddenAt = -Infinity;

        this._node = document.realCreateElement("div");
        this._node.className = "tooltip";
        this._node.hidden = true;
        document.body.appendChild(this._node);

        window.addEventListener("pointerover", (e) => {
            if(e.pointerType == "mouse")
                this._setTarget(this._findTarget(e.target));
        }, { capture: true });
        document.documentElement.addEventListener("pointerleave", () => this._setTarget(null));

        window.addEventListener("focusin", (e) => {
            if(KeyboardFocus.active)
                this._setTarget(this._findTarget(e.target));
        }, { capture: true });

        // Hide the tooltip when the user does something.  It's shown again after moving to something else.
        for(let type of ["pointerdown", "keydown", "wheel", "scroll", "focusout", "pp:statechange"])
            window.addEventListener(type, () => this._hide(), { capture: true, passive: true });
    }

    _findTarget(node)
    {
        let target = node.closest?.(".popup");

        // The context menu shows tooltips in a fixed place.
        if(!target?.dataset.popup || target.closest(".popup-context-menu"))
            return null;
        return target;
    }

    _setTarget(target)
    {
        if(target == this._target)
            return;

        this._hide();
        this._target = target;
        if(target == null)
            return;

        let delay = performance.now() - this._hiddenAt < skipDelayTime? 0:showDelay;
        this._timer = realSetTimeout(() => this._show(), delay);
    }

    _hide()
    {
        realClearTimeout(this._timer);
        if(this._node.hidden)
            return;

        this._node.hidden = true;
        this._hiddenAt = performance.now();
    }

    _show()
    {
        // The target may have been removed while we were waiting.
        let text = this._target.dataset.popup;
        if(!text || !this._target.checkVisibility())
            return;

        // Measure this at the edge of the window, since text wraps if there isn't enough space beside it.
        this._node.style.left = this._node.style.top = "0";
        this._node.textContent = text;
        this._node.hidden = false;

        // Put the tooltip above the target, or below it if there isn't enough space or .popup-bottom is set.
        let margin = 6;
        let targetRect = this._target.getBoundingClientRect();
        let { width, height } = this._node.getBoundingClientRect();
        let y = targetRect.top - height - margin;
        if(y < margin || this._target.classList.contains("popup-bottom"))
            y = targetRect.bottom + margin;

        // Center it if we can.
        let x = targetRect.left + (targetRect.width - width) / 2;
        x = Math.max(Math.min(x, document.documentElement.clientWidth - width - margin), margin);

        this._node.style.left = `${Math.round(x)}px`;
        this._node.style.top = `${Math.round(y)}px`;
    }
}
