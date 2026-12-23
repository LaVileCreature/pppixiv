import test from 'node:test';
import assert from 'node:assert/strict';
import { getLetter, getZoomDirection } from '../web/vview/util/keys.js';

test("letters use what the key types", () => {
    // [layout, code, key, expected]
    let tests = [
        ["US", "KeyQ", "q", "Q"],
        ["US, caps lock or shift", "KeyB", "B", "B"],
        ["French", "KeyA", "q", "Q"],
        ["French", "KeyZ", "w", "W"],
        ["French", "KeyQ", "a", "A"],
        ["French", "KeyW", "z", "Z"],
        ["French", "Semicolon", "m", "M"],
        ["French", "KeyM", ",", null],
        ["French", "Digit2", "é", null],
        ["German", "KeyY", "z", "Z"],
        ["German", "KeyZ", "y", "Y"],
        ["Dvorak", "KeyN", "b", "B"],
        ["Dvorak", "KeyQ", "'", null],
        ["Dvorak", "KeyW", ",", null],
        ["Dvorak", "Semicolon", "s", "S"],
        ["Bépo", "KeyW", "é", null],
        ["Bépo", "KeyV", ".", null],
        ["Turkish", "Semicolon", "ş", null],
    ];
    for(let [layout, code, key, expected] of tests)
        assert.equal(getLetter({ code, key }), expected, `${layout} ${code} ${key}`);
});

test("letters of other alphabets use the key's position", () => {
    let tests = [
        ["Russian", "KeyB", "и", "B"],
        ["Russian", "KeyB", "И", "B"],
        ["Russian", "KeyS", "ы", "S"],
        ["Russian", "Semicolon", "ж", null],
        ["Ukrainian", "KeyS", "і", "S"],
        ["Greek", "KeyF", "φ", "F"],
        ["Greek", "KeyQ", ";", "Q"],
        ["Greek", "KeyW", "ς", "W"],
        ["Hebrew", "KeyB", "נ", "B"],
        ["Hebrew", "KeyQ", "/", "Q"],
        ["Hebrew", "KeyW", "'", "W"],
        ["Arabic", "KeyV", "ر", "V"],
        ["Thai", "KeyB", "\u0E34", "B"],
        ["Japanese kana", "KeyQ", "た", "Q"],
        ["Korean", "KeyQ", "ㅂ", "Q"],
    ];
    for(let [layout, code, key, expected] of tests)
        assert.equal(getLetter({ code, key }), expected, `${layout} ${code} ${key}`);
});

test("other keys aren't letters", () => {
    for(let [code, key] of [["Space", " "], ["Escape", "Escape"], ["Digit1", "1"], ["KeyE", "Dead"], ["KeyA", "Process"], ["", ""]])
        assert.equal(getLetter({ code, key }), null, code);

    // Browsers can send events without a key when they fill in a form.
    assert.equal(getLetter({}), null);
    assert.equal(getZoomDirection({}), null);
});

test("zoom keys work with different layouts", () => {
    // [layout, code, key, shiftKey, expected]
    let tests = [
        ["US", "Equal", "=", false, +1],
        ["US", "Equal", "+", true, +1],
        ["US", "Minus", "-", false, -1],
        ["US", "Minus", "_", true, -1],
        ["Number pad", "NumpadAdd", "+", false, +1],
        ["Number pad", "NumpadSubtract", "-", false, -1],
        ["French", "Equal", "=", false, +1],
        ["French", "Digit6", "-", false, -1],
        ["French", "Digit6", "6", true, null],
        ["German", "BracketRight", "+", false, +1],
        ["German", "Slash", "-", false, -1],
        ["Swedish", "Minus", "+", false, +1],
        ["Swedish", "Slash", "-", false, -1],
        ["Japanese", "Minus", "-", false, -1],
        ["Japanese", "Minus", "=", true, +1],
        ["Japanese", "Equal", "^", false, +1],
        ["Japanese", "Semicolon", "+", true, +1],
        ["Czech", "Digit1", "+", false, null],
        ["Czech", "Minus", "=", false, +1],
        ["Czech", "Slash", "-", false, -1],
        ["US", "Digit0", "0", false, null],
        ["US", "KeyB", "b", false, null],
    ];
    for(let [layout, code, key, shiftKey, expected] of tests)
        assert.equal(getZoomDirection({ code, key, shiftKey }), expected, `${layout} ${code} ${key}`);
});
