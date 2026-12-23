// Helpers for shortcuts that work with any keyboard layout.
//
// KeyboardEvent.key is what the key types, and KeyboardEvent.code is where it is, named after the US layout.
// The key with Q printed on it on a French keyboard has the code "KeyA".

// Greek and Hebrew keyboards type punctuation with some of the keys that have Latin letters printed on them.
const punctuationLetters = {
    "KeyQ;": "Q",
    "KeyQ/": "Q",
    "KeyW'": "W",
};

// Return the letter of a key event in upper case, or null if it isn't for a letter.
//
// This is the letter printed on the key.  Keyboards for other alphabets, such as Russian, have Latin letters
// printed in the same places as US keyboards, so use the key's position for those.
export function getLetter({ key="", code="" })
{
    if(/^[a-z]$/i.test(key))
        return key.toUpperCase();

    // This includes marks, since vowels are separate characters in some alphabets, such as Thai.
    if(/^[\p{L}\p{M}]$/u.test(key) && !/^\p{Script=Latin}$/u.test(key))
        return code.match(/^Key([A-Z])$/)?.[1] ?? null;

    return punctuationLetters[code + key] ?? null;
}

// Return 1 if a key event is for zooming in, -1 if it's for zooming out, or null if it's something else.  This
// doesn't check for Ctrl.
export function getZoomDirection({ key="", code="", shiftKey=false })
{
    // Czech keyboards type + with the 1 key.  Leave it alone, since Ctrl-1 switches tabs, and they also have =.
    if(code == "Digit1" && !shiftKey)
        return null;

    // These are in different places in most layouts.  For example, + in Swedish is where - is on US keyboards.
    if(key == "+" || key == "=")
        return +1;
    if(key == "-")
        return -1;

    // These can type something else, such as _ if shift is pressed, or ^ on Japanese keyboards.
    if(code == "Equal" || code == "NumpadAdd")
        return +1;
    if(code == "Minus" || code == "NumpadSubtract")
        return -1;

    return null;
}
