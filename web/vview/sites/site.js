import { helpers } from '/vview/misc/helpers.js';

// Each site we support has a singleton Site class.  We currently only support
// using a single site (the site we're on) and only create its singleton.
export class Site
{
    constructor()
    {
        this.dataSourcesByUrl = {};
    }

    // Run initial setup.  Return false if initialization failed and we should stop.
    async init() { return true; }

    // This is called early in initialization.  If we're running natively and the URL is
    // empty, navigate to a default directory, so we don't start off on an empty page
    // every time.  If we're on Pixiv, make sure we're on a supported page.
    async setInitialUrl() { }

    // Return the data source for a URL, or null if the page isn't supported.
    getDataSourceForUrl(url) { return null; }

    // Create the data source for a given URL.
    //
    // If we've already created a data source for this URL, the same one will be
    // returned.
    createDataSourceForUrl(url, {
        // If force is true, we'll always create a new data source, replacing any
        // previously created one.
        force=false,

        // If startAtBeginning is true, the data source page number in url will be
        // ignored, returning to page 1.  This only matters for data sources that support
        // a start page.
        startAtBeginning=false,
    }={})
    {
        let args = new helpers.args(url);

        let dataSourceClass = this.getDataSourceForUrl(url);
        if(dataSourceClass == null)
        {
            console.error("Unexpected path:", url.pathname);
            return;
        }

        // See if we already have a data source for this URL.
        let { canonicalUrl, expandThumbs } = this._getDataSourceKey(url);
        let oldDataSource = this.dataSourcesByUrl[canonicalUrl];
        if(!force && oldDataSource != null)
        {
            // console.log("Reusing data source for", url.toString());
            // If the URL has a page number in it, only return it if this data source can load the
            // page the caller wants.  If we have a data source that starts at page 10 and the caller
            // wants page 1, the data source probably won't be able to load it since pages are always
            // contiguous.
            let page = oldDataSource.getStartPage(args);
            if(!oldDataSource.canLoadPage(page))
                console.log(`Not using cached data source because it can't load page ${page}`);
            else
            {
                // Update this in the data source's URL, so it's kept in links to other searches.
                let oldArgs = new helpers.args(oldDataSource.url);
                if(oldArgs.get("#expand-thumbs") != expandThumbs)
                {
                    oldArgs.set("#expand-thumbs", expandThumbs);
                    oldDataSource.url = oldArgs.url;
                }
                return oldDataSource;
            }
        }
        
        // The search page isn't part of the canonical URL, but keep it in the URL we create
        // the data source with, so it starts at the current page.
        let baseUrl = helpers.getCanonicalUrl(url, { startAtBeginning }).url.toString();
        let dataSource = new dataSourceClass({ url: baseUrl });
        this.dataSourcesByUrl[canonicalUrl] = dataSource;

        // If the user is refreshing the search, make sure we actually load it again.
        if(force)
            dataSource.clearCachedRequests();

        return dataSource;
    }

    // Canonicalize a URL to look it up in dataSourcesByUrl.  We only keep one data source around for
    // each canonical URL (eg. search filters).
    _getDataSourceKey(url)
    {
        let canonicalArgs = helpers.getCanonicalUrl(url, { startAtBeginning: true });

        // Expanding manga pages only affects how results are displayed, so don't throw away results
        // when it changes.
        let expandThumbs = canonicalArgs.hash.get("expand-thumbs");
        canonicalArgs.hash.delete("expand-thumbs");
        return { canonicalUrl: canonicalArgs.url.toString(), expandThumbs };
    }

    // Return the data source we've already created for a URL, or null if there isn't one.
    getExistingDataSourceForUrl(url)
    {
        return this.dataSourcesByUrl[this._getDataSourceKey(url).canonicalUrl] ?? null;
    }

    // If we have the given data source cached, discard it, so it'll be recreated
    // the next time it's used.
    discardDataSource(dataSource)
    {
        let urlsToRemove = [];
        for(let url in this.dataSourcesByUrl)
        {
            if(this.dataSourcesByUrl[url] === dataSource)
                urlsToRemove.push(url);
        }

        for(let url of urlsToRemove)
            delete this.dataSourcesByUrl[url];
    }
}
