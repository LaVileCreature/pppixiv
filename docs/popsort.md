# Popularity sort without Premium

The Sort menu in tag searches has two extra entries:

- **Popular** searches `<tags> 100000users入り`, `<tags> 50000users入り` and so on down to 50,
  then a few pages of the regular search.
- **Popular recent** sorts the most recent works, up to 20 pages (1,200). Combine it with Time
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
  don't disappear while you're looking at them. It works in every other list too.

Muted works are left out completely instead of being shown as muted, so no counts are requested for them.
If the last 20 search pages only had hidden works, searching stops.

Works whose count isn't known are ranked by their tag, and are never hidden by a minimum. Their counts are
requested again when Pixiv stops limiting requests, and once more at the end.

**Rank by** changes the order:

- **Bookmarks per day** divides by the work's age, which is at least a day.
- **Bookmarks per view** pulls works with few views towards a typical rate, so they don't all end up first.
  Older saved counts don't have views, so they're requested again.

## Without tags

**Popular** also works with an empty search. It searches only for the users入り tags, which finds works
from all of Pixiv. This finds a lot of works, so use Time and **# Bookmarks** with it, or an index. There's no
regular search without a tag, so works that nobody has tagged aren't found.

## Popularity index

**Index** in a tag search counts bookmarks ahead of time. **Popular** then shows those works right away,
and only searches for what the index doesn't have. Choose:

- **Tags:** any search, or nothing for all of Pixiv.
- **Time:** a period, or your own dates. If there's no end, updates add new works.
- **Works:** ones that are tagged as popular, with a minimum number of bookmarks, or every work. Every work
  finds popular works that nobody has tagged, but takes much longer, and needs a tag.

The number of works, time and download size are estimated before you start. Indexes can have up to 100,000
works. Pixiv only gives bookmark counts for one work at a time, so this takes about 0.2 seconds for each work,
and it isn't possible to index all of Pixiv.

An index is created in the background while any Pixiv tab is open. It's saved after each search page, and
continues later if every tab is closed. Popularity sorts that you're looking at go first. Only one index is
created at a time, by one tab.

An index is used by every search that it has the works for:

- Searches with the same tags. If the index covers their whole period, the tags in it aren't searched again
  except for new works, or not at all if it was updated in the last hour.
- Searches with more tags, a shorter period or other filters. Their works are shown right away, and then
  the search continues normally, without counting works in the index again. An index without tags is used by all
  searches. This isn't possible for searches with "or" or parentheses, unless they're the same as the index.

It isn't used for title and caption searches, or by **Popular recent**.

Counts in an index get old. The first 120 works are counted again when they're shown if they need it, and
**Update** does this for the rest, along with looking for new works. **Update automatically** does this every
day or week while a Pixiv tab is open. It's off by default, and doesn't continue indexes that are paused.

Exported data includes indexes. Importing one that you already have keeps whichever was saved last.

## Artist pages

**Popular** in an artist's Sort menu works the same way. An artist's own tag list says which users入り tags
they have, so only those are requested. All of the artist's other works are then counted, newest first,
and sorted with them.

## Bookmarks and Following

**Popular** sorts all of a user's bookmarks, or the ones with the selected tag. Public and private bookmarks are
sorted together if both are shown.

**Popular recent** in Following sorts the newest 1,200 works of the artists you follow.

Neither uses the users入り tags, since these lists can't be searched for them.

## Code

- `web/vview/sites/pixiv/data-sources/popularity-sort.js`: which pages to load and how to sort them.
  `PopularitySort.run` keeps going until everything is counted, calling `onUpdate` with everything sorted
  so far. If it's aborted, calling it again continues where it was. Settings are in `popularitySortDefaults`.
- `web/vview/misc/bookmark-counts.js`: bookmark count requests, caching and rate limiting. Settings are
  in `bookmarkCountDefaults`.
- `web/vview/misc/popularity-index.js`: what's in an index, and which works in it match a search.
- `web/vview/misc/popularity-indexer.js`: finds and counts an index's works. `PopularityIndexer.run` can be
  aborted at any time and continues where it was. Pixiv has at most 1000 pages for a search, so if there's more,
  it searches again up to the date it reached. Settings are in `popularityIndexerDefaults`.
- `web/vview/sites/pixiv/popularity-indexes.js`: stores indexes, and runs the indexer. Each index's works are in
  a separate database, `ppixiv-popularity-index-<id>`. Tabs use a lock to decide which one runs it.
- `web/vview/widgets/popularity-index-dialog.js`: the dialog.
- `web/vview/misc/background-sleep.js`: timers that aren't slowed down in background tabs.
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
artists, bookmarks and Following), along with `rank=day` or `rank=view`. The **Sort new searches by** setting
only adds this to links to new searches, so existing links don't change.

## Rate limiting

Pixiv limits requests by IP, so all tabs share one limit through `localStorage`
(`ppixiv-bookmark-count-rate`): at most 10 count requests per second. Being limited slows requests
down, and 5 failures in a row stop them for a minute. This doubles up to 20 minutes if it keeps happening.
While requests are stopped, works without a cached count are ranked by tag. Once there's something to
show, no more search pages are loaded until requests continue, since their works couldn't be counted. Then
the works that were missed are counted.

Counts are cached for 1/20 of the work's age, from 3 hours to 30 days. Works that can't be read are
skipped for an hour without slowing down other requests, unless several fail in a row.

Indexes keep their own counts. **Update** requests ones older than 1/10 of the work's age again, from 1 to 180
days. Indexes only make 3 requests at once instead of 4, and load at most one search page per second.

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
- Works per tag without any other tags: 100000: 559, 50000: 3,679, 30000: 7,719, 10000: 80,719, 5000: 137,275,
  3000: 59,387, 1000: 840,750, 500: 598,561, 300: 66,879, 100: 1,732,828, 50: 194,103 (2026-12-22).
- Searching for only excluded tags doesn't return anything.
- Date filters use days in Japan, and include both days. The landscape filter is a ratio of at least 3:2,
  portrait is at most 2:3, and square is exactly 1:1.
- No request returns bookmark counts for several works. `/touch/ajax/illust/details/many` has up to 100 works, but
  leaves them out. `/ajax/user/<id>/profile/illusts` returns display info for works by any artist.
- A count request downloads about 7 KB.
- About 370 count requests over a few minutes, at around 6 per second, weren't limited. The actual limit
  isn't known.
