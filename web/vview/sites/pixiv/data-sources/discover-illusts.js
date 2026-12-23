// /discovery - Recommended Works

import DataSource, { createHideBookmarkedButton } from '/vview/sites/data-source.js';
import Widget from '/vview/widgets/widget.js';
import { helpers } from '/vview/misc/helpers.js';

export default class DataSource_Discovery extends DataSource
{
    get name() { return "discovery"; }
    get pageTitle() { return "Discovery"; }
    getDisplayingText() { return "Recommended Works"; }
    get ui() { return UI; }
    get canHideBookmarked() { return true; }
    get estimatedItemsPerPage() { return 60; }

    async loadPageInternal(page)
    {
        // Get "mode" from the URL.  If it's not present, use "all".
        let mode = this.url.searchParams.get("mode") || "all";
        let result = await helpers.pixivRequest.getOrThrow("/ajax/discovery/artworks", {
            limit: this.estimatedItemsPerPage,
            mode: mode,
            lang: "en",
        });

        // result.body.recommendedIllusts[].recommendMethods, recommendSeedIllustIds
        // has info about why it recommended it.
        let thumbs = result.body.thumbnails.illust;
        await ppixiv.mediaCache.addMediaInfosPartial(thumbs, "normal");

        let mediaIds = [];
        for(let thumb of thumbs)
            mediaIds.push(helpers.mediaId.fromIllustId(thumb.id));

        ppixiv.tagTranslations.addTranslationsDict(result.body.tagTranslation);
        return { mediaIds }
    }
}

class UI extends Widget
{
    constructor({ dataSource, ...options })
    {
        super({ ...options, template: `
            <div>
                <div class=box-button-row>
                    ${ helpers.createBoxLink({label: "Everything",    popup: "Show all works",           dataType: "all" }) }
                    ${ helpers.createBoxLink({label: "All-ages only", popup: "Show only all-ages works", dataType: "safe" }) }
                    ${ helpers.createBoxLink({label: "R18 only",      popup: "Show only R18 works",      dataType: "r18", classes: ["r18"] }) }
                    ${ createHideBookmarkedButton() }
                </div>
            </div>
        `});

        dataSource.setItem(this.root, { type: "all", fields: {mode: "all"}, defaults: {mode: "all"} });
        dataSource.setItem(this.root, { type: "safe", fields: {mode: "safe"}, defaults: {mode: "all"} });
        dataSource.setItem(this.root, { type: "r18", fields: {mode: "r18"}, defaults: {mode: "all"} });
        dataSource.setupHideBookmarked(this.root);
    }
}
