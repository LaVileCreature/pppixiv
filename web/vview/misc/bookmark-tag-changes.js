// Combine tags that were changed in the bookmark tag list with tags that were changed somewhere else.
//
// savedTags are the tags currently on the bookmark, and previousTags were the tags on the bookmark when
// the tag list was last refreshed.  selectedTags are the tags that are selected in the list, which may
// not be saved yet.  Return savedTags with the user's changes since the last refresh.
export function mergeSelectedTags({ savedTags, previousTags, selectedTags })
{
    let added = selectedTags.filter((tag) => !previousTags.includes(tag) && !savedTags.includes(tag));
    let removed = previousTags.filter((tag) => !selectedTags.includes(tag));
    return [...savedTags.filter((tag) => !removed.includes(tag)), ...added];
}
