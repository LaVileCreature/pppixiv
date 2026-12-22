import test from 'node:test';
import assert from 'node:assert/strict';
import './lib/browser.mjs';
import { retryUntilLoaded, waitToRetry } from '../web/vview/misc/retry.js';

const { default: ZipImagePlayer } = await import('../web/vview/widgets/zip-image-player.js');
const { helpers } = await import('../web/vview/misc/helpers.js');

test("loading is tried again until it works", async() => {
    let attempts = [];
    let load = (succeedAt) => retryUntilLoaded(async(attempt) => {
        attempts.push(attempt);
        return attempt == succeedAt;
    }, { delays: [1, 1] });

    assert.equal(await load(1), true);
    assert.deepEqual(attempts, [0, 1]);

    // Give up at the end.
    attempts = [];
    assert.equal(await load(5), false);
    assert.deepEqual(attempts, [0, 1, 2]);
});

test("retries stop when they're cancelled", async() => {
    let abort = new AbortController();
    let attempts = 0;
    let result = retryUntilLoaded(async() => { attempts++; return false; }, { signal: abort.signal, delays: [100000] });
    await new Promise((resolve) => setTimeout(resolve, 5));
    abort.abort();
    assert.equal(await result, false);
    assert.equal(attempts, 1);

    await waitToRetry(100000, { signal: abort.signal });
});

test("retry right away when we're back online", async() => {
    let wait = waitToRetry(100000);
    window.dispatchEvent(new Event("online"));
    await wait;
});

// Create a ZIP like Pixiv's animations: uncompressed, with no data descriptors.
function makeZip(files)
{
    let parts = files.map((data) => {
        let header = new DataView(new ArrayBuffer(30));
        header.setUint32(0, 0x04034b50, true);
        header.setUint32(18, data.length, true);
        header.setUint32(22, data.length, true);
        return Buffer.concat([Buffer.from(header.buffer), Buffer.from(data)]);
    });
    let end = Buffer.alloc(30);
    end.writeUInt32LE(0x02014b50);
    return Buffer.concat([...parts, end]);
}

test("animations continue after a failed download", async() => {
    let zip = makeZip(["frame 1", "frame 2", "frame 3"]);
    let responses = [
        // The connection is lost during the second frame.
        zip.subarray(0, 60),
        zip,
    ];
    helpers.pixivRequest = {
        sendPixivRequest: async() => {
            let data = responses.shift();
            return data && { ok: true, headers: new Headers(), body: { }, arrayBuffer: async() => new Uint8Array(data).buffer };
        },
    };
    globalThis.document = { createElement: () => ({ }) };

    let errors = 0;
    let player = new ZipImagePlayer({
        metadata: { frames: [{ delay: 100 }, { delay: 100 }, { delay: 100 }] },
        source: "https://i.pximg.net/a.zip",
        canvas: { getContext: () => ({ }) },
        onerror: () => errors++,
    });
    player._decodeFrames = async() => { };
    player._displayFrame = async() => { };

    // Seeking before there's anything to show doesn't change the frame.
    player.setCurrentFrameTime(0.1);
    assert.equal(player.getCurrentFrame(), 0);

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(player.frameData.length, 1);

    window.dispatchEvent(new Event("online"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(errors, 0);
    let frames = await Promise.all(player.frameData.map((blob) => blob.text()));
    assert.deepEqual(frames, ["frame 1", "frame 2", "frame 3"]);

    player.setCurrentFrameTime(0.1);
    assert.equal(player.getCurrentFrame(), 1);
    player.stop();
});
