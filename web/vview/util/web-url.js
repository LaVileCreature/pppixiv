// Helpers for links that come from Pixiv, such as links in user profiles.

// Parse a link, and return null if it isn't a regular web link.  Links that come from users should
// never be able to do anything else, like run javascript: URLs.
export function parseWebUrl(url, base)
{
    try {
        url = new URL(url, base);
    } catch(e) {
        return null;
    }

    return url.protocol == "http:" || url.protocol == "https:"? url:null;
}

// Find the real link inside Pixiv's silly jump.php links.  Return null if the link isn't valid.
export function resolvePixivLink(link, base)
{
    // These can either be /jump.php?url or /jump.php?url=url.
    let url = parseWebUrl(link, base);
    if(url == null || url.pathname != "/jump.php")
        return url?.toString() ?? null;

    let target = url.searchParams.get("url");
    if(target == null)
    {
        try {
            target = decodeURIComponent(url.search.substr(1)); // remove "?"
        } catch(e) {
            return null;
        }
    }

    return parseWebUrl(target)?.toString() ?? null;
}
