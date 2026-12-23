import DataSource, { createHideBookmarkedButton, TagDropdownWidget } from '/vview/sites/data-source.js';
import PopularityPages, { setupRankDropdown } from '/vview/sites/pixiv/data-sources/popularity-pages.js';
import Widget from '/vview/widgets/widget.js';
import { DropdownMenuOpener } from '/vview/widgets/dropdown.js';
import { helpers } from '/vview/misc/helpers.js';

// bookmark_new_illust.php, bookmark_new_illust_r18.php
export default class DataSource_NewPostsByFollowing extends DataSource
{
    get name() { return "new_works_by_following"; }
    get pageTitle() { return "Following"; }
    getDisplayingText() { return "Following"; }
    get ui() { return UI; }
    get canHideBookmarked() { return true; }

    constructor(args)
    {
        super(args);
        this.bookmarkTags = [];
    }

    // The popularity sort's pages don't match up with Pixiv's pages.
    get supportsStartPage() { return !this._sortByPopularity; }

    async loadPageInternal(page)
    {
        if(this._sortByPopularity)
        {
            // There's no end to this list, so only sort recent works.
            this._popularityPages ??= new PopularityPages({
                dataSource: this,
                mode: "crawl",
                fetchPage: async({ page }) => {
                    let { mediaIds, isLastPage } = await this._requestPage(page);
                    return { mediaIds, lastPage: isLastPage? page:page+1 };
                },
            });
            return await this._popularityPages.loadPage(page);
        }

        let { mediaIds } = await this._requestPage(page);
        return { mediaIds };
    }

    // Load a page of the newest works.
    async _requestPage(page)
    {
        let currentTag = this.url.searchParams.get("tag") || "";
        let r18 = this.url.pathname == "/bookmark_new_illust_r18.php";
        let result = await helpers.pixivRequest.getOrThrow("/ajax/follow_latest/illust", {
            p: page,
            tag: currentTag,
            mode: r18? "r18":"all",
        });

        let data = result.body;

        // Add translations.
        ppixiv.tagTranslations.addTranslationsDict(data.tagTranslation);

        // Store bookmark tags.
        this.bookmarkTags = data.page.tags;
        this.bookmarkTags.sort((lhs, rhs) => lhs.toLowerCase().localeCompare(rhs.toLowerCase()));
        this.callUpdateListeners();

        // Mark works that were posted since the last visit.  If we're sorting by popularity, new works can be
        // anywhere in the list, so the user might not see them.
        await this.updateNewWorks(`following/${r18? "r18":"all"}/${currentTag}`,
            data.thumbnails.illust.map(({ id }) => id), { page, filtered: this._sortByPopularity });

        // Populate thumbnail data with this data.
        await ppixiv.mediaCache.addMediaInfosPartial(data.thumbnails.illust, "normal");

        let mediaIds = [];
        for(let illust of data.thumbnails.illust)
            mediaIds.push(helpers.mediaId.fromIllustId(illust.id));

        return { mediaIds, isLastPage: data.page.isLastPage ?? mediaIds.length == 0 };
    }
};

class UI extends Widget
{
    constructor({ dataSource, ...options })
    {
        super({ ...options, template: `
            <div>
                <div class=box-button-row>
                    ${ helpers.createBoxLink({label: "Sort",        classes: ["sort-button"] }) }
                    ${ helpers.createBoxLink({label: "Rank by",     classes: ["rank-button"] }) }
                    ${ helpers.createBoxLink({label: "R18 only",    popup: "Show only R18 works", dataType: "bookmarks-new-illust-ages-r18", classes: ["r18"] }) }
                    ${ helpers.createBoxLink({label: "All tags",    popup: "Follow tags", icon: "ppixiv:tag", classes: ["follow-tag-button", "premium-only"] }) }
                    ${ createHideBookmarkedButton() }
                </div>
            </div>
        `});

        this.dataSource = dataSource;

        dataSource.setupDropdown(this.querySelector(".sort-button"), [{
            createOptions: { label: "Newest", dataset: { default: true } },
            setupOptions: { fields: {"#order": null, "#rank": null} }
        }, {
            // This is our own sort.  See popularity-sort.js.
            createOptions: { label: "Popular recent", popup: "The most bookmarked of the newest works" },
            setupOptions: { fields: {"#order": "popular"} }
        }]);

        // Choose how works are ordered by our popularity sort.
        let rankButton = this.querySelector(".rank-button");
        rankButton.hidden = !dataSource._sortByPopularity;
        setupRankDropdown(dataSource, rankButton);

        class FollowTagDropdown extends TagDropdownWidget
        {
            refreshTags()
            {
                // Refresh the bookmark tag list.
                let currentTag = dataSource.url.searchParams.get("tag") || "All tags";

                for(let tag of this.root.querySelectorAll(".tag-entry"))
                    tag.remove();

                this.addTagLink("All tags");
                for(let tag of dataSource.bookmarkTags)
                    this.addTagLink(tag);

                // If we don't have the tag list yet because we're still loading the page, fill in
                // the current tag, to reduce flicker as the page loads.
                if(dataSource.bookmarkTags.length == 0 && currentTag != "All tags")
                    this.addTagLink(currentTag);
            }

            addTagLink(tag)
            {
                // Work around Pixiv always returning a follow tag named "null" for some users.
                if(tag == "null")
                    return;

                let label = tag;
                if(tag == "All tags")
                    tag = null;

                let a = helpers.createBoxLink({
                    label,
                    classes: ["tag-entry"],
                    link: "#",
                    asElement: true,
                    dataType: "following-tag",
                });

                if(label == "All tags")
                    a.dataset.default = 1;

                dataSource.setItem(a, { fields: {"tag": tag} });

                this.root.appendChild(a);
            };
        };
        
        // Create the follow tag dropdown.
        new DropdownMenuOpener({
            button: this.querySelector(".follow-tag-button"),
            createDropdown: ({...options}) => new FollowTagDropdown({dataSource, ...options}),
        });

        dataSource.setItem(this.root, {
            type: "bookmarks-new-illust-ages-r18",
            toggle: true,
            urlFormat: "path",
            fields: {"/path": "bookmark_new_illust_r18.php"},
            defaults: {"/path": "bookmark_new_illust.php"},
        });

        dataSource.setupHideBookmarked(this.root);
    }
}
