// Encode a Pixiv video to MJPEG, using an MKV container.
//
// Other than having to wrangle the MKV format, this is easy: the source files appear to always
// be JPEGs, so we don't need to do any conversions and the encoding is completely lossless (other
// than the loss Pixiv forces by reencoding everything to JPEG).  The result is standard and plays
// in eg. VLC, but it's not a WebM file and browsers don't support it.  These can also be played
// when reading from the local API, since it'll decode these videos and turn them back into a ZIP.

import EncodeMKV from '/vview/misc/encode-mkv.js';
import { getDownloadFilename, getFilenameValues } from '/vview/misc/download-filename.js';
import ZipImageDownloader from '/vview/misc/zip-image-downloader.js';
import { ProgressMessage } from '/vview/widgets/message-widget.js';
import { helpers } from '/vview/misc/helpers.js';

export default class PixivUgoiraDownloader
{
    constructor(illustData)
    {
        this.illustData = illustData;
        this.metadata = illustData.ugoiraMetadata;
        this.mimeType = illustData.ugoiraMetadata.mimeType;
        this.frames = [];

        this.save();
    }

    async save()
    {
        let progress = new ProgressMessage();
        try {
            await this._saveMKV({
                onprogress: (value) => progress.show(`Downloading animation: ${Math.floor(value*100)}%`),
            });
            progress.hide();
        } catch(e) {
            console.error("Couldn't save animation:", e);
            ppixiv.message.show(`Couldn't save animation: ${e.message ?? e}`, { timeout: 10000 });
        }
    }

    async _saveMKV({ onprogress })
    {
        onprogress(0);

        let downloader = new ZipImageDownloader(this.metadata.originalSrc, { onprogress });
        let frameCount = this.metadata.frames.length;
        while(1)
        {
            let file = await downloader.getNextFrame();
            if(file == null)
                break;
            this.frames.push(file);
        }

        if(this.frames.length < frameCount)
            throw new Error("The file is incomplete");

        // Some posts have the wrong dimensions in illustData (63162632).  If we use it, the resulting
        // file won't play.  Decode the first image to find the real resolution.
        let img = document.createElement("img");
        let blob = new Blob([this.frames[0]], {type: this.mimeType || "image/png"});
        let firstFrameURL = URL.createObjectURL(blob);
        img.src = firstFrameURL;

        await helpers.other.waitForImageLoad(img);

        URL.revokeObjectURL(firstFrameURL);
        let width = img.naturalWidth;
        let height = img.naturalHeight;

        let encoder = new EncodeMKV(width, height);

        // Add each frame to the encoder.
        for(let frame = 0; frame < frameCount; ++frame)
        {
            let frameData = this.frames[frame];
            let duration = this.metadata.frames[frame].delay;
            encoder.add(frameData, duration);
        };

        // There's no way to encode the duration of the final frame of an MKV, which means the last frame
        // will be effectively lost when looping.  In theory the duration field on the file should tell the
        // player this, but at least VLC doesn't do that.
        //
        // Work around this by repeating the last frame with a zero duration.
        //
        // In theory we could set the "invisible" bit on this frame ("decoded but not displayed"), but that
        // doesn't seem to be used, at least not by VLC.
        let frameData = this.frames[frameCount-1];
        encoder.add(frameData, 0);

        // Build the file.
        let mkv = encoder.build();
        let filename = getDownloadFilename(ppixiv.settings.get("download_filename"), getFilenameValues(this.illustData));
        helpers.saveBlob(mkv, `${filename}.mkv`);
    }
}

