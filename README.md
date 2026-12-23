# ppixiv (popsort)

This is a modified version of [ppixiv](https://github.com/ppixiv/ppixiv), a userscript that replaces
Pixiv's interface with a better image viewer. ppixiv is made by its
[original authors](https://github.com/ppixiv/ppixiv/graphs/contributors), and this repository keeps
their full history. This version isn't affiliated with them, so please don't report its bugs to them.

It's based on ppixiv r258, without VView, the original's Windows app for viewing local files. The original
readme is in [docs/ppixiv-readme.md](docs/ppixiv-readme.md).

## What's different

Finding works:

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

Viewing works:

- Thumbnails show the title and artist under the cursor, and the number of bookmarks if it's already known.
- The right-click menu stays open after a quick click. It still works by holding the button.
- Almost everything can be used with the keyboard. Press **?** for a list of shortcuts.
- Choose how downloaded files are named in the settings, under **Other**.
- Saving shows its progress, retries failed pages and reports errors.
- Searches, works, artists and images that fail to load show the error and can be retried.

Speed:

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

The sorts are in the Sort menu of each list. See [docs/popsort.md](docs/popsort.md) for how they work and what
they can miss.

## Building

The version number comes from the original project's release tags, so fetch those first:

```
git fetch https://github.com/ppixiv/ppixiv --tags
python -m vview.build.build_ppixiv
```

Then install `output/ppixiv-main.user.js` in a userscript manager. It's only been tested with
Violentmonkey in Chrome. It has its own name, so it's installed separately from the original script.
Disable the original while using this one.

Run the tests with `node --test test/*.mjs`.
