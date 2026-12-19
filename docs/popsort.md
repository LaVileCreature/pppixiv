# Popularity sort without Premium

The Sort menu in tag searches has two extra entries:

- **Popular (free)** searches `<tags> 100000users入り`, `<tags> 50000users入り` and so on down to 50,
  then a few pages of the regular search.
- **Popular (recent crawl)** sorts the most recent works, up to 20 pages (1,200). Combine it with Time
  for "top this week".

Results are shown as soon as the first dozen works are counted. Searching and counting continue in the
background while you browse, and everything found so far is sorted together each time, so the order is
always exact for the works counted so far. A work that has outgrown its tag moves to where it belongs
when it's counted, even if that's above works that are already shown. Works nobody has tagged are only
found by the regular search at the end, if they're recent enough.

The gallery is updated at most every 1.5 seconds. The first thumbnail you can see stays where it is, and
a message says how many works were sorted above it. If you're at the top, you stay at the top. While you're
viewing a work, the gallery waits until you go back. Moving between works uses the order at that moment.
"Sorted all N works" means it's finished.

Sorting stops when you leave the search, and continues where it was if you go back to it. A big tag can
take a long time, and may be paused by Pixiv's limits (see below). **# Bookmarks** and Time make it faster.

Search pages are remembered for 5 minutes, so changing filters or switching between the two sorts doesn't
request them again. Refreshing the search forgets them.

Small searches are treated differently. Up to 2 pages (120 works), only the regular search is used.
Up to 10 pages, the regular search at the end covers every work instead of only the newest 300.

All other search filters apply as usual. Some searches are handled differently:

- Title/caption searches can't use the tags, so they only sort recent works.
- Exact tag searches look for the tags in the normal mode, since the exact mode only matches the plain
  users入り tag. Works that don't have every tag are then left out. This isn't possible with "or" or
  parentheses, so these only sort recent works.
- Searches that already have a users入り tag are sorted completely, newest works first.

These filters work without Premium in these modes:

- **# Bookmarks** sets a minimum. Tiers below half of it aren't searched, so works with very outdated
  tags can be missed.
- **Hide bookmarked** leaves out works you've bookmarked. This is decided when a work is found, so works
  don't disappear while you're looking at them.

Muted works are left out completely instead of being shown as muted, so no counts are requested for them.
If the last 20 search pages only had hidden works, searching stops.

Works whose count isn't known are ranked by their tag, and are never hidden by a minimum. Their counts are
requested again when Pixiv stops limiting requests, and once more at the end.

**Rank by** changes the order:

- **Bookmarks per day** divides by the work's age, which is at least a day.
- **Bookmarks per view** pulls works with few views towards a typical rate, so they don't all end up first.
  Older saved counts don't have views, so they're requested again.

## Artist pages

**Popular** in an artist's Sort menu works the same way. An artist's own tag list says which users入り tags
they have, so only those are requested. All of the artist's other works are then counted, newest first,
and sorted with them.

## Code

- `web/vview/sites/pixiv/data-sources/popularity-sort.js`: which pages to load and how to sort them.
  `PopularitySort.run` keeps going until everything is counted, calling `onUpdate` with everything sorted
  so far. If it's aborted, calling it again continues where it was. Settings are in `popularitySortDefaults`.
- `web/vview/misc/bookmark-counts.js`: bookmark count requests, caching and rate limiting. Settings are
  in `bookmarkCountDefaults`.
- `web/vview/misc/request-cache.js`: remembers search pages.
- `web/vview/sites/pixiv/data-sources/popularity-pages.js`: connects these to a data source, and shows
  progress. Results are split into pages of 60. A page waits until there are enough works for it, or
  sorting is finished. Each update replaces the pages the data source has already loaded
  (`IllustIdList.replaceAll`), and sends `results-changed` to the data source.
- `web/vview/screen-search/search-view.js`: `_refreshChangedResults` handles `results-changed`.
- `web/vview/sites/pixiv/data-sources/search-illusts.js` and `artist.js`: load works for it.
- `DataSource.interruptLoading` is called by `app.js` when navigating to a different search, and stops
  sorting. Without it, the app waits for the first page to finish loading before it navigates, which can
  take a long time here. `startup` continues it.

The mode is stored in the URL hash (`#ppixiv?popsort=hybrid` or `popsort=crawl`, and `order=popular` for
artists), along with `rank=day` or `rank=view`.

## Rate limiting

Pixiv limits requests by IP, so all tabs share one limit through `localStorage`
(`ppixiv-bookmark-count-rate`): at most 10 count requests per second. Being limited slows requests
down, and 5 failures in a row stop them for a minute. This doubles up to 20 minutes if it keeps happening.
While requests are stopped, works without a cached count are ranked by tag. Once there's something to
show, no more search pages are loaded until requests continue, since their works couldn't be counted. Then
the works that were missed are counted.

Counts are cached for 1/20 of the work's age, from 3 hours to 30 days. Works that can't be read are
skipped for an hour without slowing down other requests, unless several fail in a row.

Users of similar scripts report being limited after about 80 to 190 count requests, so be careful about
increasing the limits.

## Build and test

    python -m vview.build.build_ppixiv
    node --test test/*.mjs

Install `output/ppixiv-main.user.js`, and disable the original ppixiv script. Don't install
`output/ppixiv.user.js`, which loads the original version from ppixiv.org.

## How Pixiv behaves

Checked on 2026-12-15 with a free account. Totals are for 初音ミク unless noted.

- Search pages have 60 works. `total` and `lastPage` are included, with `lastPage` limited to 1000.
- Adding ` 10000users入り` in tag mode also matches tags like `VOCALOID10000users入り` (about 1,700
  works). Exact tag mode only matches the plain tag (11 works). Without a space there are no results.
- "or" and `-tag` work with a tag added to the end, with or without parentheses.
- Exact tag searches with `-tag` never have any results, so excluded tags aren't sent to Pixiv and are
  filtered out of the results instead.
- Tags, title and caption mode matches the tags. Title and caption mode doesn't.
- Works per tag: 100000: 25, 50000: 104, 30000: 193, 20000: 0, 10000: about 1,700, 5000: 2,579, 3000: 24,
  1000: 12,658, 500: 8,630, 300: 41, 100: 28,889, 50: 400. 20000 isn't used.
- `/ajax/illust/<id>` returns `bookmarkCount` without cookies, including for R-18 works (R-18G wasn't
  checked). Requests took around 600 ms.
- `popular.permanent` and `popular.recent` have 6 and 7 works in the same format as search results. They
  ignore search filters, so they're only used if there aren't any.
- About 370 count requests over a few minutes, at around 6 per second, weren't limited. The actual limit
  isn't known.
