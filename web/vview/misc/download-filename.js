// File names for downloads, using a format chosen by the user.
//
// This doesn't depend on the rest of the application, so it can be tested with node --test.
import { getPixivDay } from '/vview/misc/popularity-index.js';

export const defaultFilenameFormat = "{artist} - {id} #{page} - {title}";

// What can be used in a format, with a description of each.
export const filenameFields = Object.freeze({
    title: "Title",
    artist: "Artist's name",
    artist_id: "Artist's ID",
    id: "Work's ID",
    page: "Page number.  This is left out if there's only one page",
    date: "Date the work was posted",
    tags: "Tags",
    original: "Pixiv's own file name",
});

// These can be any length, so they're shortened if the whole name is too long.
const longFields = ["tags", "title", "artist"];

// Most filesystems allow 255 bytes or characters.  Leave some room for the browser to add " (1)" and its own
// temporary extension.
const maxBytes = 220;

// Return the values to use for a work.  page is the page being downloaded, or null for all of them.
export function getFilenameValues(mediaInfo, { userName=mediaInfo.userName, page=null }={})
{
    let { illustId, illustTitle, userId, createDate, tagList, mangaPages, pageCount=mangaPages?.length } = mediaInfo;
    let originalUrl = page != null? mangaPages?.[page]?.urls.original:null;
    return {
        title: illustTitle,
        artist: userName,
        artist_id: userId,
        id: illustId,
        page: page != null && pageCount > 1? page + 1:null,
        date: isNaN(Date.parse(createDate))? null:getPixivDay(createDate),
        tags: tagList?.join(" "),
        original: originalUrl?.match(/([^/]+)\.[^./]+$/)?.[1] ?? illustId,
    };
}

// Return the fields in a format that don't exist.
export function getUnknownFields(format)
{
    return [...format.matchAll(/\{([^{}]*)\}/g)].map(([, name]) => name).filter((name) => !(name in filenameFields));
}

// Return a file name, not including the extension.  values is from getFilenameValues.
export function getDownloadFilename(format, values)
{
    let originalFormat = format;
    values = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, cleanFilename(String(value ?? ""))]));

    // If something doesn't have a value, usually the page number, remove what's in front of it too, like
    // " #{page}", "_p{page}" or " (page {page})".
    let isEmpty = (name) => values[name] == "";
    format = format.replace(/((?:[\s#_.,([-]+(?:page|p)?[\s#_.-]*)?)\{(\w+)\}([)\]]?)/gi, (text, before, name, after) => {
        if(!isEmpty(name))
            return text;
        let isInside = after != "" && before.includes(after == ")"? "(":"[");
        return isInside? "":after;
    });

    // If that was at the beginning, remove what's after it instead.
    if(isEmpty(originalFormat.match(/^\{(\w+)\}/)?.[1]))
        format = format.replace(/^[\s_.,-]+/, "");

    let build = () => cleanFilename(format.replace(/\{([^{}]*)\}/g, (text, name) => values[name] ?? text));

    // Shorten whatever is longest until it fits.
    let result = build();
    while(getByteLength(result) > maxBytes)
    {
        let name = longFields.filter((name) => format.includes(`{${name}}`)).
            sort((lhs, rhs) => getByteLength(values[rhs]) - getByteLength(values[lhs]))[0];
        let shortened = shorten(values[name] ?? "");
        if(shortened == "")
        {
            // This is all text from the format itself.
            while(getByteLength(result) > maxBytes)
                result = shorten(result);
            break;
        }
        values[name] = shortened;
        result = build();
    }

    return result || values.id || "download";
}

function getByteLength(text)
{
    return new TextEncoder().encode(text).length;
}

// Remove the last character.  This doesn't split characters that are stored as two.
function shorten(text)
{
    return [...text].slice(0, -1).join("");
}

// Replace characters that can't be used in file names.
function cleanFilename(text)
{
    return text.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "_").replace(/\s+/g, " ").trim();
}
