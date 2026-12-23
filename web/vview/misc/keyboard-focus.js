// Most of our buttons aren't <button>s, so browsers don't let the user tab to them or press them with the
// keyboard.  This handles that for all of them.

const buttonSelector = ".box-link, .icon-button, .right-side-button, .edit-button, .check-group-button, .group-suggestions-button";
const focusableSelector = "a[href], button, input, select, textarea, [contenteditable], [tabindex='0'], [tabindex='1']";

// Return true if node only has icons in it.  Icon fonts have text, but it's the name of the icon.
function isIconOnly(node)
{
    let walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while(walker.nextNode())
    {
        let text = walker.currentNode;
        if(text.data.trim() != "" && !text.parentElement.closest(".font-icon, svg, style"))
            return false;
    }
    return true;
}

// Icons have tooltips, but screen readers don't see them.
function refreshLabel(node)
{
    let popup = node.closest("[data-popup]")?.dataset.popup;
    if(popup && isIconOnly(node))
        node.setAttribute("aria-label", popup);
}

// Allow focusing all buttons inside root, which can be a DocumentFragment.
export function makeButtonsFocusable(root)
{
    for(let node of root.querySelectorAll(buttonSelector))
        makeButtonFocusable(node);
}

export function makeButtonFocusable(node)
{
    // Links can already be focused.  Skip buttons that are just the icon for a link.
    if(node.closest("a[href]") == null && !node.hasAttribute("tabindex"))
    {
        node.setAttribute("role", "button");
        node.setAttribute("tabindex", "0");
    }

    refreshLabel(node);
}

// Return everything inside root that can be focused, in order.
export function getFocusableNodes(root)
{
    return [...root.querySelectorAll(focusableSelector)].filter((node) =>
        !node.disabled && node.checkVisibility({ checkVisibilityCSS: true }));
}

export default class KeyboardFocus
{
    // This is true if the user is moving the focus with the keyboard.
    //
    // Clicking on a button also focuses it.  We don't want that to change what keys do, since keys like space
    // are shortcuts.
    static active = false;

    // True if the mouse has moved since then.
    static _mouseMoved = false;

    // Return the focused element if the user moved to it with the keyboard, and hasn't used the mouse since.
    static get latestElement()
    {
        return this.active && !this._mouseMoved? document.activeElement:null;
    }

    static init()
    {
        window.addEventListener("keydown", (e) => this._onkeydown(e), { capture: true });
        window.addEventListener("pointerdown", () => this.active = false, { capture: true });
        window.addEventListener("pointermove", (e) => {
            // Browsers also send this if something else moves under the cursor.
            if(e.movementX || e.movementY)
                this._mouseMoved = true;
        }, { capture: true, passive: true });
        window.addEventListener("focusin", (e) => refreshLabel(e.target), { capture: true });
    }

    static _onkeydown(e)
    {
        if(e.key == "Tab")
        {
            this.active = true;
            this._mouseMoved = false;
            return;
        }

        if(!this.active || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || !(e.target instanceof Element))
            return;

        if(this._handleKey(e))
        {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }

    static _handleKey(e)
    {
        switch(e.key)
        {
        case "Enter":
        case " ":
            // The browser handles links and real buttons.
            if(!e.target.matches("[role=button]") || e.target.matches("button, a[href]"))
                return false;

            if(!e.repeat)
                e.target.click();
            return true;

        case "ArrowDown":
        case "ArrowUp":
        {
            // Move through menus with the arrow keys.
            let menu = e.target.closest(".popup-menu-box");
            if(menu == null || e.target.matches("input, select"))
                return false;

            let nodes = getFocusableNodes(menu);
            let idx = nodes.indexOf(e.target) + (e.key == "ArrowDown"? +1:-1);
            nodes[(idx + nodes.length) % nodes.length]?.focus();
            return true;
        }

        default:
            return false;
        }
    }
}
