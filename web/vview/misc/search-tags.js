// Add tags to a search, or exclude them from it.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.

function normalize(tag)
{
    return tag.normalize("NFKC").toLowerCase();
}

// Split a search into its tags.  Tags that are part of a group, like "(a or b)", have grouped set.
function parseSearch(search)
{
    let words = search.split(/[\s　]+/).filter((word) => word != "");
    let isOr = (word) => word?.toLowerCase() == "or";
    let depth = 0;
    return words.map((word, idx) => {
        // Tags can contain parentheses themselves, like "abc(def)", which isn't a group.
        let depthBefore = depth;
        for(let c of word)
            depth += c == "("? 1:c == ")"? -1:0;

        let grouped = depthBefore != 0 || depth != 0 || word.startsWith("(") || isOr(word) || isOr(words[idx-1]) || isOr(words[idx+1]);
        let excluded = word.startsWith("-");
        return { word, grouped, excluded, tag: normalize(excluded? word.substr(1):word) };
    });
}

// Split excluded tags out of a search.  Return the rest of the search and a list of tags to exclude.
//
// Pixiv doesn't return anything for exact tag searches with excluded tags, so we have to exclude them ourself.
export function splitExcludedTags(search)
{
    let words = parseSearch(search);
    let isExcluded = ({ excluded, grouped }) => excluded && !grouped;
    return {
        tags: words.filter((word) => !isExcluded(word)).map(({ word }) => word).join(" "),
        excludedTags: words.filter(isExcluded).map(({ tag }) => tag),
    };
}

// Return the normalized tags in a search as { tags, excludedTags }, or null if it has "or" or parentheses.
export function getSearchTerms(search)
{
    let words = parseSearch(search);
    if(words.some(({ grouped }) => grouped))
        return null;

    return {
        tags: words.filter(({ excluded }) => !excluded).map(({ tag }) => tag),
        excludedTags: words.filter(({ excluded }) => excluded).map(({ tag }) => tag),
    };
}

// Return true if a work has any of the tags returned by splitExcludedTags.
export function hasExcludedTags(workTags, excludedTags)
{
    return excludedTags.length > 0 && workTags.some((tag) => excludedTags.includes(normalize(tag)));
}

// Return the search with tag added, or with -tag added if exclude is true.  If the search has the opposite,
// replace it.  Return null if this wouldn't do anything useful.
export function changeSearchTag(search, tag, { exclude=false }={})
{
    let words = parseSearch(search);
    let newWord = exclude? `-${tag}`:tag;

    // Leave groups alone.  Tags added to the end apply to the whole search.
    let existing = words.find((word) => !word.grouped && word.tag == normalize(tag));
    if(existing?.excluded == exclude)
        return null;

    if(existing)
        existing.word = newWord;
    else
        words.push({ word: newWord });

    // Pixiv can't search for nothing but excluded tags.
    if(words.every(({ word }) => word.startsWith("-")))
        return null;

    return words.map(({ word }) => word).join(" ");
}
