// Handle preloading images.
//
// If we have a reasonably fast connection and the site is keeping up, we can just preload
// blindly and let the browser figure out priorities.  However, if we preload too aggressively
// for the connection and loads start to back up, it can cause image loading to become delayed.
// For example, if we preload 100 manga page images, and then back out of the page and want to
// view something else, the browser won't load anything else until those images that we no
// longer need finish loading.
//
// ImagePreloader is told the media ID that we're currently showing, the ID that we want to
// speculatively load, and other nearby works.  Loads are split into two queues:
//
// - Previews and Pixiv's 1200x1200 "regular" images are small, and are enough to make changing images
// look fast, so these are always first.  For the post being viewed, this includes every page, so the
// whole post can be looked through before any original image is loaded.
// - Everything else is only started when there are no small images left to load.  ViewerImages uses
// waitForSmallImages to do the same thing.  Once the current image is finished, small images for nearby
// works are next, so looking around quickly is fast, and then original images for the next image.
//
// Each queue loads one image at a time.  On a slow connection, loading several at once makes each of them
// take longer, including the one being looked at, and we want them in order.
//
// Loads are cancelled when they're no longer needed.
//
// The "idle" event is sent when there's nothing left to load for the image being viewed, so other
// things like search thumbnails can wait until then.  "busy" is sent when that changes.

import LocalAPI from '/vview/misc/local-api.js';
import { setLowResImage } from '/vview/misc/low-res-images.js';
import { helpers } from '/vview/misc/helpers.js';

// The number of small images to load at once.  See above.
const maxSmallPreloads = 1;

// The image ResourceLoader singleton.
export default class ImagePreloader extends EventTarget
{
    // Return the singleton, creating it if needed.
    static get singleton()
    {
        if(ImagePreloader._singleton == null)
            ImagePreloader._singleton = new ImagePreloader();
        return ImagePreloader._singleton;
    };

    constructor()
    {
        super();

        // The _preloader objects that we're currently running.
        this.preloads = [];

        // A queue of URLs that we've finished preloading recently.  We use this to tell if
        // we don't need to run a preload.
        this.recentlyPreloadedUrls = [];

        // URLs in recentlyPreloadedUrls that failed to load.
        this._failedUrls = new Set();

        // Works that are near the current one.  See setSpeculativeImage.
        this._nearbyMediaIds = [];

        // True if we're still loading small images for the current or next image.
        this._loadingImportantImages = false;

        // The last time a small image finished loading.  See waitForSmallImages.
        this._lastSmallImageFinishedAt = Date.now();

        // True if we have full info for the current image, so we know everything it needs.
        this._currentInfoLoaded = true;

        // See idle.
        this._idle = true;
    }

    // Return true if there's nothing left to load for the image being viewed, or if no image is
    // being viewed.  This doesn't include far away manga pages, which are only loaded slowly.
    get idle() { return this._idle; }

    // Set the media ID the user is currently viewing.  If mediaId is null, the user isn't
    // viewing an image (eg. currently viewing thumbnails).
    async setCurrentImage(mediaId)
    {
        if(this.currentMediaId == mediaId)
            return;

        this.currentMediaId = mediaId;
        this._currentInfoLoaded = mediaId == null;

        // We're busy until we know there's nothing to load for the new image.
        if(mediaId != null)
            this._setIdle(false);

        // Cancel loads for the previous image, and start anything we can without full image info.
        this.checkFetchQueue();

        // Don't guess the main image's URL if there's a smaller image to load first, since they'd compete with
        // each other.  We'll have image info by the time that finishes.
        await this.guessPreload(this._getRegularImageUrlForMediaId(mediaId) == null? mediaId:null);

        // Stop if the illust was changed while we were loading.
        if(mediaId == null || this.currentMediaId != mediaId)
            return;

        // Get the image data.  This will often already be available.  If it fails, there's
        // nothing more we can load.
        await ppixiv.mediaCache.getMediaInfo(mediaId);
        if(this.currentMediaId != mediaId)
            return;

        this._currentInfoLoaded = true;
        this.checkFetchQueue();
    }

    // Set the media ID we want to speculatively load, which is the next or previous image in
    // the current search.  If mediaId is null, we don't want to speculatively load anything.
    //
    // If full is false, only load small images that don't need full image info.
    //
    // nearbyMediaIds are other works that the user may look at soon, in the order to load them.  We only load
    // small images for these, after the current image is finished.
    async setSpeculativeImage(mediaId, { full=true, nearbyMediaIds=[] }={})
    {
        this._nearbyMediaIds = nearbyMediaIds;
        if(this._speculativeMediaId == mediaId && this._speculativeFull == full)
        {
            this.checkFetchQueue();
            return;
        }

        this._speculativeMediaId = mediaId;
        this._speculativeFull = full;
        this.checkFetchQueue();

        if(mediaId == null || !full)
            return;

        // Get the image data.  This will often already be available.
        await ppixiv.mediaCache.getMediaInfo(mediaId);

        // Stop if the illust was changed while we were loading.
        if(this._speculativeMediaId != mediaId)
            return;

        this.checkFetchQueue();
    }

    // See if we need to start or stop preloads.  We do this when we have new illustration info,
    // and when a fetch finishes.
    checkFetchQueue()
    {
        let { small, large, other, mainImageUrl, loadingImportantImages } = this._getWantedPreloads();
        this._loadingImportantImages = loadingImportantImages;

        // Cancel preloads that we don't want anymore.  They'll be removed from this.preloads once
        // the cancellation completes.
        //
        // If a large preload isn't one of the next few that we want, cancel it too, so it doesn't
        // delay more important ones.  If the image being viewed isn't finished, cancel everything else, so it
        // doesn't have to share the connection.
        let maxLargePreloads = mainImageUrl != null? 1:8;
        let largeQueue = [...large, ...other];
        let wantedUrls = new Set([...small, ...largeQueue.slice(0, maxLargePreloads)].map(({ url }) => url));
        for(let preload of this.preloads)
        {
            if(!preload.aborted && !wantedUrls.has(preload.url))
                preload.cancel();
        }

        // Run a few small preloads at a time, and only start large ones when there are no small ones
        // left.  Let the ones that are running finish.
        if(small.length > 0)
        {
            let running = small.filter(({ url }) => this._isPreloading(url)).length;
            for(let preload of small)
            {
                if(running >= maxSmallPreloads)
                    break;
                if(this._isPreloading(preload.url))
                    continue;

                preload.small = true;
                this._startPreload(preload);
                running++;
            }
        }
        else if(largeQueue.length > 0)
        {
            if(!largeQueue.some(({ url }) => this._isPreloading(url)))
                this._startPreload(largeQueue[0]);
        }

        // See if we've become idle.
        this._setIdle(this.currentMediaId == null || (this._currentInfoLoaded && small.length == 0 && large.length == 0));
    }

    _setIdle(idle)
    {
        if(idle == this._idle)
            return;

        this._idle = idle;
        this.dispatchEvent(new Event(idle? "idle":"busy"));
    }

    // Return the URL of the 1200x1200 image that ViewerImages will show while mediaId is loading, or null if it
    // won't use one.
    _getRegularImageUrlForMediaId(mediaId)
    {
        if(mediaId == null)
            return null;

        let mediaInfo = ppixiv.mediaCache.getMediaInfoSync(mediaId, { full: false });
        let { page } = helpers.mediaId.parse(mediaId);
        return this._getRegularImageUrl(mediaInfo, page);
    }

    // Return the URL of the 1200x1200 image for a page of mediaInfo, or null if there isn't one.  This uses the
    // same URL as ViewerImages.
    _getRegularImageUrl(mediaInfo, page)
    {
        if(mediaInfo == null || ppixiv.mobile || mediaInfo.illustType == 2 || mediaInfo.illustType == "video")
            return null;

        return helpers.pixiv.getRegularImageUrl(mediaInfo.previewUrls?.[page]);
    }

    _startPreload(preload)
    {
        this.preloads.push(preload);
        let failed = false;
        preload.finished = preload.start().catch((e) => {
            console.error("Error preloading:", preload.url, e);
            failed = true;
        }).then(() => {
            // Add the URL to recentlyPreloadedUrls, so we don't try to preload this
            // again for a while.  We do this even on error, so we don't try to load
            // failing images repeatedly.
            //
            // Don't do this if the request was aborted, since that just means the user
            // navigated away.
            if(!preload.aborted)
            {
                this.recentlyPreloadedUrls.push(preload.url);
                for(let url of this.recentlyPreloadedUrls.splice(0, this.recentlyPreloadedUrls.length - 1000))
                    this._failedUrls.delete(url);

                if(failed)
                    this._failedUrls.add(preload.url);
                else
                    this._failedUrls.delete(preload.url);

                if(preload.small)
                    this._lastSmallImageFinishedAt = Date.now();
            }

            // When the preload finishes (successful or not), remove it from the list.
            this.preloads.splice(this.preloads.indexOf(preload), 1);

            // See if we need to start another preload.
            this.checkFetchQueue();
        });
    }

    // Return true if url has finished preloading recently, or if it's being preloaded now.
    isPreloadedOrLoading(url)
    {
        return this.isPreloaded(url) || this._isPreloading(url);
    }

    // Return true if url has finished preloading recently.  If succeeded is true, only return true if it
    // loaded successfully.
    isPreloaded(url, { succeeded=false }={})
    {
        if(succeeded && this._failedUrls.has(url))
            return false;
        return this.recentlyPreloadedUrls.includes(url);
    }

    // Wait until small images for the current image are loaded, and for the next image if we expect the
    // user to keep going.  See _getWantedPreloads.
    //
    // If none of them finish for stallTime, stop waiting, so a stuck image doesn't keep the original image
    // from loading.
    async waitForSmallImages({ signal, stallTime=30000 })
    {
        let lastProgress = Date.now();
        while(this._loadingImportantImages && !signal.aborted)
        {
            // Wait for any of the small images that are running.
            let running = this.preloads.filter(({ small, aborted }) => small && !aborted);
            if(running.length == 0)
                return;

            lastProgress = Math.max(lastProgress, this._lastSmallImageFinishedAt);
            let remaining = lastProgress + stallTime - Date.now();
            if(remaining <= 0)
            {
                console.log("Small images aren't loading.  Not waiting for them any longer.");
                return;
            }

            let stopWaiting = new AbortController();
            try {
                await Promise.race([
                    ...running.map(({ finished }) => finished),
                    helpers.other.sleep(remaining, { signal: AbortSignal.any([signal, stopWaiting.signal]) }).catch(() => { }),
                ]);
            } finally {
                stopWaiting.abort();
            }
        }
    }

    // Return true if we're currently preloading url.
    _isPreloading(url)
    {
        return this.preloads.some((preload) => preload.url == url && !preload.aborted);
    }

    // Return the preloads that we want and haven't finished recently, in priority order:
    //
    // small: small images, starting with the ones we need for the current and next image
    // large: full images for the current and next image and nearby manga pages, and small images for nearby
    // works
    // other: anything else, which is loaded slowly once there's nothing else to do
    //
    // If the full image for the current image is first in large, mainImageUrl is its URL.
    _getWantedPreloads()
    {
        // If we're not viewing an image, we don't want to preload anything.
        if(this.currentMediaId == null)
            return { small: [], large: [], other: [], loadingImportantImages: false };

        let current = this._createPreloadersForIllust(this.currentMediaId, { isCurrent: true });
        let next = this._createPreloadersForIllust(this._speculativeMediaId, { full: this._speculativeFull });

        // Until we have info for the current image, we don't know what its main image is.
        let nearby = !this._currentInfoLoaded? []:
            this._nearbyMediaIds.flatMap((mediaId) => this._createPreloadersForIllust(mediaId, { full: false }).small);

        // The next image is often another page of the same post, so remove duplicates.
        let seenUrls = new Set(this.recentlyPreloadedUrls);
        let filter = (preloads) => preloads.filter(({ url }) => {
            if(seenUrls.has(url))
                return false;
            seenUrls.add(url);
            return true;
        });

        // If we're only preloading part of the next image, the user just opened an image and may not be
        // going any further, so don't make the current image wait for it.
        let importantImages = filter(this._speculativeFull? [...current.small, ...next.small]:current.small);

        // Finish the image being viewed before loading anything for nearby works.  Other original images are
        // big, so they're last, starting with the one we'll go to next.
        let small = [...importantImages, ...filter([...next.small, ...current.nearbySmall])];
        let mainImage = filter(current.large.slice(0, 1));
        return {
            loadingImportantImages: importantImages.length > 0,
            mainImageUrl: mainImage[0]?.url ?? null,
            small,
            large: [...mainImage, ...filter([...nearby, ...next.large.slice(0, 1), ...current.large.slice(1), ...next.large])],
            other: filter([...current.other, ...next.other]),
        };
    }

    // Return preloaders to load resources for the given illustration:
    //
    // small: small images for the requested page.  If isCurrent is true, this is the post being
    // viewed, and this includes 1200x1200 images for every page.
    // nearbySmall: previews for nearby manga pages, if we don't have 1200x1200 images for them
    // large: full images for the requested page and nearby manga pages
    // other: anything else, which is only loaded if there's nothing else to do
    //
    // If full image info isn't loaded yet or full is false, large and other only have what we can
    // load without it.
    _createPreloadersForIllust(mediaId, { full=true, isCurrent=false }={})
    {
        let results = { small: [], nearbySmall: [], large: [], other: [] };
        if(mediaId == null)
            return results;

        let fullInfo = full? ppixiv.mediaCache.getMediaInfoSync(mediaId):null;
        let mediaInfo = fullInfo ?? ppixiv.mediaCache.getMediaInfoSync(mediaId, { full: false });
        if(mediaInfo == null)
            return results;

        // Don't precache muted images.
        if(ppixiv.muting.anyTagMuted(mediaInfo.tagList))
            return results;
        if(ppixiv.muting.isUserIdMuted(mediaInfo.userId))
            return results;

        // If this is a video, preload the poster.
        if(mediaInfo.illustType == "video")
        {
            results.large.push(new ImgResourceLoader([mediaInfo.mangaPages[0].urls.poster]));
            return results;
        }

        // Preload thumbs first, since they'll load much faster.  Don't preload local thumbs,
        // since they're generated on-demand by the local server and are just as expensive to
        // load as the full image.
        let previewUrls = mediaInfo.previewUrls ?? [];
        let addPreview = (list, page) =>
        {
            let url = previewUrls[page];
            if(url != null && LocalAPI.shouldPreloadThumbs(mediaId, url))
                list.push(new LowResImageLoader(url));
        };

        // If this is an animation, preload the preview and the ZIP.
        if(mediaInfo.illustType == 2 && !helpers.mediaId.isLocal(mediaId))
        {
            addPreview(results.small, 0);

            // Don't preload ZIPs in Firefox.  It has a bug in Fetch: when in an incognito window,
            // the actual streaming file read in IncrementalReader will stop returning data  after a
            // couple seconds if it overlaps with this non-streaming read.  (It also has another bug:
            // this non-streaming read will prevent the unrelated streaming read from streaming, so
            // image loading will block until the file finishes loading instead of loading smoothly.)
            let firefox = navigator.userAgent.indexOf("Firefox/") != -1;
            let zipUrl = fullInfo?.ugoiraMetadata?.originalSrc;

            // If we're already viewing this, the viewer is loading the ZIP itself.  If we started it
            // earlier, let it finish.
            if(zipUrl != null && !firefox && (!isCurrent || this._isPreloading(zipUrl)))
                results.large.push(new FetchResourceLoader(zipUrl));

            return results;
        }

        // Otherwise, preload the images, starting with the requested page.  ViewerImages doesn't use the
        // preview if the 1200x1200 image is already loaded.
        let { page } = helpers.mediaId.parse(mediaId);
        let regularUrl = this._getRegularImageUrl(mediaInfo, page);
        if(regularUrl == null || !this.isPreloaded(regularUrl, { succeeded: true }))
            addPreview(results.small, page);

        // Add Pixiv's 1200x1200 images.  If this is the post being viewed, add every page before any
        // original image is loaded, starting with this page and going forwards, then the pages before it.
        let regularPages = [page];
        if(isCurrent)
        {
            for(let p = page + 1; p < previewUrls.length; ++p)
                regularPages.push(p);
            for(let p = page - 1; p >= 0; --p)
                regularPages.push(p);
        }

        let hasRegularImage = new Set();
        for(let p of regularPages)
        {
            let regularUrl = this._getRegularImageUrl(mediaInfo, p);
            if(regularUrl == null)
                continue;

            results.small.push(new LowResImageLoader(regularUrl));
            hasRegularImage.add(p);
        }

        let addMainImage = (list, page, options) =>
        {
            let url = fullInfo?.getMainImageUrl(page).url;
            if(url != null)
                list.push(new ImgResourceLoader([url], options));
        };
        addMainImage(results.large, page);

        // Preload the remaining pages.  If we're in partial preload mode, only preload nearby pages.
        let preloadMode = ppixiv.settings.get("preload_manga");
        for(let p = 0; p < previewUrls.length; ++p)
        {
            if(p == page)
                continue;

            // We don't need a preview if we're loading the 1200x1200 image.
            let nearby = p >= page - 2 && p < page + 2;
            if(!hasRegularImage.has(p))
            {
                if(nearby)
                    addPreview(results.nearbySmall, p);
                else if(preloadMode != "partial")
                    addPreview(results.other, p);
            }

            // Stagger loading pages that aren't near the current page.
            if(preloadMode == "full" || (preloadMode == "partial" && nearby))
                addMainImage(nearby? results.large:results.other, p, { staggered: !nearby });
        }

        return results;
    }

    // Try to start a guessed preload.
    //
    // This uses guessImageUrl to try to figure out the image URL earlier.  Normally
    // we have to wait for the image info request to finish before we have the image URL
    // to start loading, but if we can guess the URL correctly then we can start loading
    // it immediately.
    //
    // If mediaId is null, stop any running guessed preload.
    async guessPreload(mediaId)
    {
        if(ppixiv.mobile)
            return;

        // See if we can guess the image's URL from previous info, or if we can figure it
        // out from another source.
        let guessedUrl = null;
        if(mediaId != null)
        {
            guessedUrl = await ppixiv.guessImageUrl.guessUrl(mediaId);
            if(this.guessedPreload && this.guessedPreload.url == guessedUrl)
                return;
        }

        // Cancel any previous guessed preload.
        if(this.guessedPreload)
        {
            this.guessedPreload.cancel();
            this.guessedPreload = null;
        }

        // Start the new guessed preload.
        if(guessedUrl)
        {
            this.guessedPreload = new ImgResourceLoader([guessedUrl], {
                onerror: () => {
                    // The image load failed.  Let guessImageUrl know.
                    // console.info("Guessed image load failed");
                    ppixiv.guessImageUrl.guessedUrlIncorrect(mediaId);
                },
            });
            this.guessedPreload.start();
        }
    }
}

// The time in milliseconds to delay loading low-priority images.
const StaggerDelay = 1500;

// A base class for fetching a single resource:
class ResourceLoader
{
    static lastLoadFinishTime = null;

    constructor({
        staggered=false,
    }={})
    {
        this.staggered = staggered;
        this.abortController = new AbortController();
    }

    get aborted()
    {
        return this.abortController.signal.aborted;
    }

    async start()
    {
        await this._waitForStaggerDelay();

        this._startedAt = Date.now();
    }

    // If this load is staggered, sleep until StaggerDelay after the previous load finished.
    async _waitForStaggerDelay()
    {
        if(ResourceLoader.lastLoadFinishTime == null)
            return;

        // Always stagger preload if the page isn't visible.
        let staggerLoad = this.staggered;
        if(document.visibilityState == "hidden")
            staggerLoad = true;

        if(!staggerLoad)
            return;

        let timeSinceLastLoad = Date.now() - ResourceLoader.lastLoadFinishTime;
        let ms = StaggerDelay - timeSinceLastLoad;
        if(ms > 0)
        {
            // console.log("Delaying staggered load by", ms);
            await helpers.other.sleep(ms);
        }
    }

    // This is called by start() once the load finishes.
    _loadFinished()
    {
        if(this.aborted)
            return;

        // Update lastLoadFinishTime.
        //
        // We don't want to set lastLoadFinishTime if this load came out of cache.  It didn't
        // actually cause a network load, so it shouldn't cause us to delay staggered loads.
        // This way, if preloading restarts we won't go back to the beginning and stagger every
        // page load even though nothing is actually happening.
        //
        // The browser won't tell us this.  Just assume it came out of cache if it completed
        // quickly, which is close enough for this.  Don't set the threshold too low, since there
        // can be delayed even with memory cache.
        let loadTook = Date.now() - this._startedAt;
        let wasCached = loadTook < 250;

        if(!wasCached)
            ResourceLoader.lastLoadFinishTime = Date.now();
    }

    // Cancel the fetch.
    cancel()
    {
        this.abortController.abort();
    }
}

// Load images with <img>:
class ImgResourceLoader extends ResourceLoader
{
    constructor(urls, {
        onerror=null,
        ...args
    }={})
    {
        super({...args});
        this.urls = urls;
        console.assert(this.urls.length > 0);

        // this.url is used as the identifier for remembering which images we've loaded
        // recently.  Use the first image in the list for this.
        this.url = urls[0];
        this.onerror = onerror;
    }

    // Start the fetch.  This should only be called once.
    async start()
    {
        await super.start();

        if(this.aborted)
            return;

        let promises = [];
        for(let url of this.urls)
        {
            let img = document.createElement("img");
            img.src = url;

            let promise = helpers.other.waitForImageLoad(img, this.abortController.signal);;
            promises.push(promise);
        }

        let isFirstError = true;
        for(let promise of promises)
        {
            let result = await promise;

            // Only report the first error.
            if(result == "failed" && this.onerror && isFirstError)
            {
                isFirstError = false;
                this.onerror();
            }
        }

        this._loadFinished();
    }
}

// Load thumbnails and 1200x1200 images, which are stored for a long time.
class LowResImageLoader extends ResourceLoader
{
    constructor(url, args)
    {
        super(args);
        this.url = url;
        this._img = document.createElement("img");
    }

    async start()
    {
        await super.start();

        if(this.aborted)
            return;

        if(await setLowResImage(this._img, this.url) == "failed")
            throw new Error("Couldn't load image");

        this._loadFinished();
    }

    cancel()
    {
        super.cancel();
        setLowResImage(this._img, null);
    }
}

// Load a resource with fetch.
class FetchResourceLoader extends ResourceLoader
{
    constructor(url, args)
    {
        super(args);
        this.url = url;
        console.assert(url);
    }

    async start()
    {
        if(this.url == null)
            return;

        await super.start();

        if(this.aborted)
            return;

        let request = helpers.pixivRequest.sendPixivRequest({
            url: this.url,
            method: "GET",
            signal: this.abortController.signal,
        });

        // Wait for the body to download before completing.  Ignore errors here (they'll
        // usually be cancellations).
        try {
            request = await request;
            await request.text();
        } catch(e) { }

        this._loadFinished();
    }
}
