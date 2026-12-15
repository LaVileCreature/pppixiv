// A list of tags, with translations in popups where available.

import Widget from '/vview/widgets/widget.js';
import { changeSearchTag } from '/vview/misc/search-tags.js';
import { helpers } from '/vview/misc/helpers.js';

// Create a link to search for a tag.  If the user is viewing a search, add buttons to add the tag to the search
// or exclude it.
export function createTagLink({ tag, label, link })
{
    let a = helpers.createBoxLink({
        label,
        classes: ["tag-entry"],
        link,
        asElement: true,
    });
    a.dataset.tag = tag;

    let search = getCurrentSearch();
    if(link == null || search == null)
        return a;

    let root = document.createElement("div");
    root.className = "tag-with-buttons";
    root.appendChild(a);

    for(let exclude of [false, true])
    {
        let newSearch = changeSearchTag(search, tag, { exclude });
        if(newSearch == null)
            continue;

        root.appendChild(helpers.createBoxLink({
            label: exclude? "−":"+",
            popup: exclude? "Exclude from search":"Add to search",
            classes: ["change-search-button"],

            // This keeps the search's sort and filters.
            link: helpers.getArgsForTagSearch(newSearch, ppixiv.plocation),
            asElement: true,
        }));
    }

    return root;
}

// If the user is viewing a tag search, or an image in one, return the search.
export function getCurrentSearch()
{
    if(ppixiv.native || helpers.pixiv.getPageTypeFromUrl(ppixiv.plocation) != "search")
        return null;
    return helpers.pixiv.getSearchTagsFromUrl(ppixiv.plocation) || null;
}

export default class TagListWidget extends Widget
{
    constructor({...options})
    {
        super({
            ...options,
            template: `
                <div class="tag-list box-button-row"></div>
            `
        });
    };

    formatTagLink(tag)
    {
        return helpers.getArgsForTagSearch(tag, ppixiv.plocation);
    };

    async set(mediaInfo)
    {
        this.mediaInfo = mediaInfo;
        this.refresh();
    }

    async refresh()
    {
        if(this.mediaInfo == null)
            return;

        let tags = [];
        let showR18 = this.mediaInfo == 1;
        let showR18G = this.mediaInfo == 1;
        for(let tag of this.mediaInfo.tagList)
        {
            // If R-18 is in the list, remove it so we can add them in the position we want.
            // This should always match xRestrict, but we check both just to be safe.
            if(tag == "R-18")
                showR18 = true;
            else if(tag == "R-18G")
                showR18G = true;
            else
                tags.push({tag});
        }

        // Add "AI" to the list.
        let showAI = this.mediaInfo.aiType == 2;
        if(showAI)
            tags.splice(0, 0, {ai: true});
        
        if(showR18G)
            tags.splice(0, 0, {tag: "R-18G"});
        else if(showR18)
            tags.splice(0, 0, {tag: "R-18"});

        // Short circuit if the tag list isn't changing, since IndexedDB is really slow.  The links depend on
        // the page we're on.
        let key = JSON.stringify([tags, ppixiv.plocation.search, getCurrentSearch()]);
        if(this._currentKey == key)
            return;

        // Look up tag translations.
        this._currentKey = key;
        let translatedTags = await ppixiv.tagTranslations.getTranslations(this.mediaInfo.tagList, "en");
        
        // Stop if the tag list changed while we were reading tag translations.
        if(this._currentKey != key)
            return;

        // Remove any old tag list and create a new one.
        helpers.html.removeElements(this.root);

        for(let {tag, ai} of tags)
        {
            if(ai)
                tag = "AI-generated";

            let translatedTag = tag;
            if(translatedTags[tag])
                translatedTag = translatedTags[tag];

            let link = this.formatTagLink(tag);
            if(ai)
                link = null;

            this.root.appendChild(createTagLink({ tag, label: translatedTag, link }));
        }
    }
}
