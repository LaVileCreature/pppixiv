# pppixiv

A userscript that replaces [Pixiv](https://www.pixiv.net)'s interface with a faster, better image viewer. It can
sort works by popularity without Pixiv Premium.

It's a fork of [ppixiv](https://github.com/ppixiv/ppixiv), with many more features. See
[what's different](#whats-different-from-ppixiv).

## Install

1. Install a userscript manager, such as [Violentmonkey](https://violentmonkey.github.io/) or
   [Tampermonkey](https://www.tampermonkey.net/).
2. **[Install pppixiv](https://github.com/LaVileCreature/pppixiv/releases/latest/download/pppixiv.user.js)**, and
   confirm in the script manager. It's also on
   [Sleazy Fork](https://sleazyfork.org/scripts/612626-pppixiv), Greasy Fork's site for scripts that must be marked
   as adult content.
3. Open or reload [Pixiv](https://www.pixiv.net).

The script manager updates it by itself when there's a new version.

- **If nothing changes on Pixiv,** the script manager may not be allowed to run scripts yet. In Chrome, open the
  extension's details and turn on **Allow User Scripts**.
- **If you use the original ppixiv,** disable it first, since only one of them can run at a time. Your settings and
  saved searches are kept.
- It's been tested with Violentmonkey in Chrome, and with Violentmonkey and Tampermonkey in Firefox. The original also
  supports Safari and phones, but this version hasn't been tested there.

Click the Pixiv icon on any page to go back to Pixiv's own interface, and the Pp icon in the corner to return.

## What's different from ppixiv

### Finding works

- **Popular:** sorts a search by bookmark count without Pixiv Premium. Results show right away and are
  sorted again as more bookmark counts come in. It also works without any tag, on artist pages, in
  bookmarks and in Following.
- **Popular recent:** does the same, but only looks at recent works.
- **Rank by:** orders them by bookmarks per day or per view instead, to find works that are getting
  popular.
- **Index:** counts bookmarks ahead of time, with or without a tag and over any period, so Popular shows works
  right away. It runs in the background, can be paused, and can be updated every day or week.
- New searches use Popular. Choose another sort in the settings with **Sort new searches by**.
- **# Bookmarks** and **Time** accept your own numbers and dates. **# Bookmarks** works without Premium when
  sorting by Popular.
- **Hide bookmarked** leaves out works you've bookmarked in every list.
- **Save** keeps a search with its sort and filters. The search box shows how many new works there are in
  each saved search. Click the number to view them.
- Works posted since your last visit are marked in searches sorted by date and in Following.
- **+** and **−** on tags add them to the current search or exclude them.
- AI-generated and muted works can be hidden completely.

[How the popularity sort works](docs/popsort.md), and what it can miss.

### Viewing works

- Thumbnails show the title and artist under the cursor, and the number of bookmarks if it's already known.
- The right-click menu stays open after a quick click. It still works by holding the button.
- Almost everything can be used with the keyboard. Press **?** for a list of shortcuts.
- Choose how downloaded files are named in the settings, under **Other**.
- Saving shows its progress, retries failed pages and reports errors.
- Searches, works, artists and images that fail to load show the error and can be retried.

### Speed

- Images show Pixiv's 1200px version while the original loads. Every page of a manga post loads at 1200px
  before any original. Only the originals of nearby pages are preloaded by default, which can be changed in
  the settings.
- The next three works and the previous one are loaded ahead of time.
- While a work is open, its images load first. Thumbnails in the search behind it wait until it's done, and
  thumbnails on the screen load before others.
- Thumbnails and 1200px images are stored for a very long time, so works you've seen before show right
  away. They're only deleted if they use more than 5 GB, starting with the ones you haven't seen for the
  longest. Original images aren't stored. Clearing Pixiv's site data in the browser deletes them.
- Leaving a search that's still loading stops its requests.

There are also many fixes to bookmarks, following, muting, slideshows, linked tabs and saved searches.

VView, the original's Windows app for viewing local files, isn't included.

## Features from ppixiv

- Endless search results, an uncluttered image view and a dark theme.
- Zoom, pan and fullscreen, with better scaling for pixel art.
- Like, bookmark, edit bookmark tags and follow with one click or a shortcut.
- Slideshows, and automatic panning.
- Seek, pause and step through animations (ugoira).
- Download animations as MKV and manga posts as ZIP.
- Translate the text in images with [Cotrans](https://cotrans.touhou.ai/). This is off unless you turn it on for a
  work, and sends its images there.
- Works on searches, artists, bookmarks, Following, rankings, recommendations and similar works.

## Bugs, ideas and contributions

Report bugs and suggest features in [Issues](https://github.com/LaVileCreature/pppixiv/issues). For bugs, include
your browser, your script manager, the script's version and what you did before it happened.

Pull requests are welcome. For bigger changes, open an issue first. Before opening a pull request, run the tests
and try the change on Pixiv. GitHub may suggest sending it to the original ppixiv, so choose
`LaVileCreature/pppixiv` as the base repository.

## Building

This needs Python 3 and git. Sass and esbuild are downloaded the first time.

```
git clone https://github.com/LaVileCreature/pppixiv
cd pppixiv
python -m vview.build.build_ppixiv
```

Then install `output/pppixiv.user.js`. Run the tests with `node --test test/*.mjs`.

The version number comes from the newest `r` tag. To release a version, commit everything, build, and attach both
files to a new GitHub release:

```
gh release create v259.100 output/pppixiv.user.js output/pppixiv.meta.js
```

## Credits

ppixiv is made by its [original authors](https://github.com/ppixiv/ppixiv/graphs/contributors), and this repository
keeps their full history. This fork isn't affiliated with them or with Pixiv, so please don't report its bugs to
them.

## License

All changes made in this fork are under the [MIT license](LICENSE).

The original ppixiv is in the public domain, except for a few parts by other people. They're listed in
[docs/third-party.txt](docs/third-party.txt), with their licenses.
