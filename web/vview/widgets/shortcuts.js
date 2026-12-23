// The list of keyboard and mouse shortcuts in settings.

import Widget from '/vview/widgets/widget.js';
import { helpers } from '/vview/misc/helpers.js';

// Each section is [title, [keys, description], ...].  Keys that are pressed together are separated by "+", and
// alternatives are separated by ", ".
const sections = [
    ["Works",
        ["Ctrl+B", "Bookmark"],
        ["Ctrl+Alt+B", "Bookmark privately"],
        ["Ctrl+Shift+B", "Remove the bookmark"],
        ["Ctrl+Alt+Shift+B", "Add a bookmark tag"],
        ["Ctrl+V", "Like"],
        ["Ctrl+S", "Download the image or video"],
        ["Ctrl+Alt+S", "Download all images as a ZIP"],
    ],
    ["Viewing a work",
        ["Ctrl+F", "Follow the artist"],
        ["Ctrl+Alt+F", "Follow the artist privately"],
        ["Ctrl+Shift+F", "Unfollow the artist"],
        ["←, →", "Previous or next image"],
        ["Shift+←, Shift+→", "Previous or next work, skipping other pages"],
        ["Home, End", "First or last page"],
        ["Ctrl+0", "Zoom in or out"],
        ["Ctrl++, Ctrl+-", "Change the zoom level"],
        ["Ctrl+P", "Turn panning on or off"],
        ["Esc", "Go back"],
        ["Top-left corner", "Move the mouse there to show the title, tags and buttons"],
    ],
    ["Videos and animations",
        ["Space", "Play or pause"],
        ["1–9", "Change the speed.  5 is normal"],
        ["Home, End", "First or last frame"],
        ["Q, W", "Previous or next frame of an animation"],
        ["M", "Mute a video"],
    ],
    ["Everywhere",
        ["Right-click", "Show the menu.  Hold the button to close it when you release it"],
        ["Shift+Right-click", "Show the browser's menu"],
        ["Ctrl+Wheel", "Change the size of thumbnails"],
        ["Alt+Enter", "Fullscreen"],
        ["Tab", "Move between buttons and works"],
        ["?", "Show this list"],
    ],
];

export default class Shortcuts extends Widget
{
    constructor({...options})
    {
        super({ ...options, template: `
            <div class=shortcuts>
                <p>Shortcuts for works also work in searches, for the work under the cursor.</p>
            </div>
        `});

        for(let [title, ...rows] of sections)
        {
            let section = this.createTemplate({ name: "section", html: `
                <section>
                    <h2></h2>
                    <dl></dl>
                </section>
            `});
            section.querySelector("h2").textContent = title;

            for(let [keys, description] of rows)
            {
                // These are swapped by a setting.
                if(helpers.shiftOpensPopupMenu && keys.includes("Right-click"))
                    keys = keys == "Right-click"? "Shift+Right-click":"Right-click";

                let dt = document.createElement("dt");
                for(let [idx, combination] of keys.split(", ").entries())
                {
                    if(idx > 0)
                        dt.append(" or ");

                    // The key can also be "+".
                    for(let [keyIdx, key] of combination.split(/\+(?!$)/).entries())
                    {
                        if(keyIdx > 0)
                            dt.append(" + ");

                        let kbd = document.createElement("kbd");
                        kbd.textContent = key == "Ctrl"? helpers.hotkeyModifierName:key;
                        dt.append(kbd);
                    }
                }

                let dd = document.createElement("dd");
                dd.textContent = description;
                section.querySelector("dl").append(dt, dd);
            }

            this.root.append(section);
        }
    }
}
