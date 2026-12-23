import { helpers } from '/vview/misc/helpers.js';

export async function importAllData()
{
    // This API is annoying: it throws an exception (rejects the promise) instead of
    // returning null.  Exceptions should be used for unusual errors, not for things
    // like the user cancelling a file dialog.
    let files;
    try {
        files = await window.showOpenFilePicker({
            multiple: false,
            types: [{
                description: 'Exported ppixiv data',
                accept: {
                    'application/json': ['.json'],
                }
            }],
        });
    } catch(e) {
        return;
    }

    let file = await files[0].getFile();
    let entries;
    try {
        entries = JSON.parse(await file.text());
    } catch(e) {
        console.log("Couldn't read exported data:", e);
    }

    // Check if this is just image edits, which is what we used to export.
    if(entries?.type == "ppixiv-image-data")
    {
        entries = {
            type: "ppixiv-export",
            data: [{
                type: "image-data",
                data: entries.data,
            }],
        };
    }

    if(entries?.type != "ppixiv-export")
    {
        ppixiv.message.show(`The file "${file.name}" doesn't contain exported ppixiv data.`);
        return;
    }

    let imported;
    try {
        imported = await importEntries(entries.data);
    } catch(e) {
        console.error("Couldn't import data:", e);
        ppixiv.message.show(`Couldn't import everything: ${e.message ?? e}`);
        return;
    }

    ppixiv.message.show(imported.length > 0? `Imported ${imported.join(", ")}`:"There's nothing new to import");
}

// Import the data in an exported file.  Return a list of what was imported, to show to the user.
export async function importEntries(entries)
{
    let formatCount = (count, one, many) => `${count.toLocaleString()} ${count == 1? one:many}`;
    let imported = [];
    for(let { type, data } of entries)
    {
        switch(type)
        {
        case "image-data":
            let { count } = await ppixiv.extraImageData.import(data);
            imported.push(`edits for ${formatCount(count, "image", "images")}`);
            break;
        case "settings":
            data = new Map(Object.entries(data));
            ppixiv.settings.setAll(data);
            imported.push(formatCount(data.size, "setting", "settings"));
            break;
        case "popularity-indexes":
            let indexCount = await ppixiv.popularityIndexes.import(data);
            if(indexCount > 0)
                imported.push(formatCount(indexCount, "popularity index", "popularity indexes"));
            break;
        case "new-works":
            // This is just what the user has already seen, so it isn't worth mentioning.
            await ppixiv.newWorks.import(data);
            break;
        default:
            console.log(`Unknown data type "${type}" in imported data, skipping.`, data);
            break;
        }
    }
    return imported;
}

export async function exportAllData()
{
    let json = JSON.stringify({
        // This lets us detect the file type.
        type: "ppixiv-export",
        data: await exportEntries(),
    });
    let blob = new Blob([json], { type: "application/json" });
    helpers.saveBlob(blob, "ppixiv export.json");
}

// Return everything to put in an exported file.  Bookmark counts aren't included, since they can be loaded again.
export async function exportEntries()
{
    let exportedItems = [];

    let imageEdits = await ppixiv.extraImageData.export();
    if(imageEdits.length > 0)
    {
        exportedItems.push({
            type: "image-data",
            data: imageEdits,
        });
    }
    
    let settings = ppixiv.settings.getAll();
    exportedItems.push({
        type: "settings",
        data: Object.fromEntries(settings),
    });

    let indexes = await ppixiv.popularityIndexes.export();
    if(indexes.length > 0)
        exportedItems.push({ type: "popularity-indexes", data: indexes });

    exportedItems.push({ type: "new-works", data: await ppixiv.newWorks.export() });
    return exportedItems;
}
