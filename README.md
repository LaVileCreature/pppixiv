# ppixiv (popsort)

This is a modified version of [ppixiv](https://github.com/ppixiv/ppixiv), a userscript that replaces
Pixiv's interface with a better image viewer. ppixiv is made by its
[original authors](https://github.com/ppixiv/ppixiv/graphs/contributors), and this repository keeps
their full history. This version isn't affiliated with them, so please don't report its bugs to them.

It's based on ppixiv r258. The original readme is in [docs/ppixiv-readme.md](docs/ppixiv-readme.md).

## What's different

- **Popular:** sorts a search by bookmark count without Pixiv Premium. Results show right away and are
  sorted again as more bookmark counts come in.
- **Popular recent:** does the same, but only looks at recent works.
- **Index:** counts bookmarks ahead of time, with or without a tag and over any period, so Popular shows works
  right away. It runs in the background and can be paused.
- **Popular** also works without any tag, to find the most popular works on Pixiv.
- **# Bookmarks** and **Hide bookmarked:** filters that work without Premium in these two sorts.
- **Rank by:** orders them by bookmarks per day or per view instead, to find works that are getting
  popular.
- **Popular** on artist pages sorts an artist's works by bookmark count.
- Works posted since your last visit are marked in searches sorted by date and in Following. **Check** in
  the search box looks for new works in a group of saved searches.
- **+** and **−** on tags add them to the current search or exclude them.
- AI-generated and muted works can be hidden completely.
- Searches, works and artists that fail to load show the error and can be retried.
- Saving shows its progress, retries failed pages and reports errors.
- Many fixes to bookmark tags, following, slideshows, shortcuts and saved searches.
- Expanding manga posts no longer reloads the search results.
- Leaving a search that's still loading stops its requests.
- Faster on slow connections: artist avatars no longer delay thumbnails, and images show Pixiv's 1200px
  version while the original loads. Every page of a manga post loads at 1200px before any original. Only
  the originals of nearby pages are preloaded by default, which can be changed in the settings.
- While a work is open, its images load first. Thumbnails in the search behind it wait until it's done.
- Thumbnails and 1200px images are stored for a very long time, so works you've seen before show right
  away. They're only deleted if they use more than 5 GB, starting with the ones you haven't seen for the
  longest. Original images aren't stored. Clearing Pixiv's site data in the browser deletes them.

The sorts are in the Sort menu of searches and artist pages. See [docs/popsort.md](docs/popsort.md) for
how they work and what they can miss.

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
