import './lib/browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

let { formatCountRange, formatDateRange } = await import('/vview/util/strings.js');

test("formatCountRange", () => {
    assert.equal(formatCountRange(null, null), null);
    assert.equal(formatCountRange("300", ""), "300+");
    assert.equal(formatCountRange("1500", null), `${(1500).toLocaleString()}+`);
    assert.equal(formatCountRange("300", "499"), "300–499");
    assert.equal(formatCountRange(null, "499"), "Up to 499");
    assert.equal(formatCountRange("abc", null), null);
});

test("formatDateRange", () => {
    let day = (value) => new Date(`${value}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
    assert.equal(formatDateRange(null, null), null);
    assert.equal(formatDateRange("2026-01-31", "2026-03-01"), `${day("2026-01-31")} – ${day("2026-03-01")}`);
    assert.equal(formatDateRange("2026-01-31", null), `Since ${day("2026-01-31")}`);
    assert.equal(formatDateRange("", "2026-03-01"), `Until ${day("2026-03-01")}`);
    assert.equal(formatDateRange("bad", null), "Since bad");
});
