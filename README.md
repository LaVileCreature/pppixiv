# ppixiv (popsort)

This is a modified version of [ppixiv](https://github.com/ppixiv/ppixiv), a userscript that replaces
Pixiv's interface with a better image viewer. ppixiv is made by its
[original authors](https://github.com/ppixiv/ppixiv/graphs/contributors), and this repository keeps
their full history. This version isn't affiliated with them, so please don't report its bugs to them.

It's based on ppixiv r258.

## What's different

- **Popular:** sorts a search by bookmark count without Pixiv Premium.
- **Popular recent:** does the same, but only looks at recent works.
- **# Bookmarks** and **Hide bookmarked:** filters that work without Premium in these two sorts.
- Expanding manga posts no longer reloads the search results.
- Leaving a search that's still loading stops its requests.
- Faster on slow connections: artist avatars no longer delay thumbnails, and images show Pixiv's 1200px
  version while the original loads. Only nearby manga pages are preloaded by default, which can be
  changed in the settings.

The sorts are in the search page's Sort menu. See [docs/popsort.md](docs/popsort.md) for how they work
and what they can miss.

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
