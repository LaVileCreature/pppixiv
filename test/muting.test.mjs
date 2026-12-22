import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSettings } from './lib/browser.mjs';

// Send messages to every other tab immediately.
let channels = [];
globalThis.BroadcastChannel = class
{
    constructor() { channels.push(this); }
    addEventListener(name, func) { this.receive = func; }
    postMessage(data)
    {
        for(let channel of channels)
            if(channel != this)
                channel.receive({ data: structuredClone(data) });
    }
};

const { default: Muting } = await import('../web/vview/misc/muting.js');
const { helpers } = await import('../web/vview/misc/helpers.js');

function setup({ premium=false }={})
{
    channels = [];
    let messages = [], requests = [];
    globalThis.ppixiv = {
        settings: makeSettings({ extraMutes: [] }),
        pixivInfo: { premium },
        message: { show: (message) => messages.push(message) },
        userCache: { getUserInfo: async(userId) => userId == "1"? { name: "user" }:null },
    };
    helpers.pixivRequest = { rpcPost: async(url, data) => { requests.push([url, data.value]); return { body: { } }; } };
    return { messages, requests };
}

test("mutes are applied in other tabs", async() => {
    setup();
    let muting = new Muting(), otherTab = new Muting();
    let changes = 0;
    otherTab.addEventListener("mutes-changed", () => changes++);

    // These are stored in settings, which are shared between tabs.
    await muting.addMute("a", "a", { type: "tag" });
    assert.equal(changes, 1);
    assert.equal(otherTab.anyTagMuted(["a"]), "a");

    // Nothing changes if a new tab sends the same mutes.
    new Muting()._broadcastMutes();
    assert.equal(changes, 1);

    muting.setMutes({ pixivMutedTags: ["b"], pixivMutedUserIds: [] });
    assert.equal(changes, 2);
});

test("users that can't be loaded can be muted and unmuted", async() => {
    let { messages, requests } = setup();
    let muting = new Muting();
    await muting.addMute("2", null, { type: "user" });
    assert.equal(muting.isUserIdMuted("2"), true);
    assert.deepEqual(messages, ["Muted the user 2"]);

    // This isn't in Pixiv's list, so don't send a request.
    await muting.unmuteUserId("2");
    assert.equal(muting.isUserIdMuted("2"), false);
    assert.deepEqual(requests, []);

    muting.setMutes({ pixivMutedTags: ["a"], pixivMutedUserIds: ["2"] });
    await muting.unmuteUserId("2");
    await muting.unmuteTag("a");
    assert.deepEqual(requests.map(([, value]) => value), ["2", "a"]);
    assert.equal(muting.isUserIdMuted("2"), false);
    assert.equal(muting.anyTagMuted(["a"]), null);
});
