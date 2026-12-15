# Popularity sort without Premium

The Sort menu in tag searches has two extra entries:

- **Popular (free)** searches `<tags> 100000users入り`, `<tags> 50000users入り` and so on down to 50,
  then a few pages of the regular search.
- **Popular (recent crawl)** sorts the most recent works, 2 pages (120 works) at a time. Combine it with
  Time for "top this week".

Results are loaded in blocks of a few search pages. Each block is sorted exactly by bookmark count,
but blocks aren't sorted against each other, so a work that has outgrown its tag can appear at the top
of a later block. Works nobody has tagged only appear at the end, if they're recent enough. Blocks
are kept small so they load quickly, unless the bookmark counts are already cached. Until
12 works are shown, blocks also stop after one search page (60 works) if they need more than 40 new
bookmark counts, so there's something to see sooner.

When flipping through images, the next block starts loading 15 works before the end of the current one.

Search pages are remembered for 5 minutes, so changing filters or switching between the two sorts doesn't
request them again. Refreshing the search forgets them.

Small searches are treated differently. Up to 2 pages (120 works), everything is sorted in one block.
Up to 10 pages, the regular search at the end covers every work instead of only the newest 300.

The regular search at the end is split into blocks of 2 pages, newest works first. A popular work that
nobody tagged can appear a block or two later than it would if they were all sorted together.

All other search filters apply as usual. Some searches are handled differently:

- Title/caption searches can't use the tags, so they only sort recent works.
- Exact tag searches look for the tags in the normal mode, since the exact mode only matches the plain
  users入り tag. Works that don't have every tag are then left out. This isn't possible with "or" or
  parentheses, so these only sort recent works.
- Searches that already have a users入り tag are sorted completely, newest works first.

These filters work without Premium in these modes:

- **# Bookmarks** sets a minimum. Tiers below half of it aren't searched, so works with very outdated
  tags can be missed.
- **Hide bookmarked** leaves out works you've bookmarked.
- **Hide seen** leaves out works you've viewed. This is decided when a block is loaded, so works don't
  disappear while you're looking at them.

Muted works are left out completely instead of being shown as muted, so no counts are requested for them.
Works whose count isn't known are never hidden by a minimum.

**Rank by** changes the order inside each block:

- **Bookmarks per day** divides by the work's age, which is at least a day.
- **Bookmarks per view** pulls works with few views towards a typical rate, so they don't all end up first.
  Older saved counts don't have views, so they're requested again.

## Artist pages

**Popular** in an artist's Sort menu works the same way. An artist's own tag list says which users入り tags
they have, so only those are requested. Artists with up to 96 works are sorted exactly. Otherwise, works
without these tags are sorted at the end in blocks of 96, newest first.

## Code

- `web/vview/sites/pixiv/data-sources/popularity-sort.js`: which pages to load and how to sort them.
  Settings are in `popularitySortDefaults`.
- `web/vview/misc/bookmark-counts.js`: bookmark count requests, caching and rate limiting. Settings are
  in `bookmarkCountDefaults`.
- `web/vview/misc/request-cache.js`: remembers search pages.
- `web/vview/sites/pixiv/data-sources/popularity-pages.js`: connects these to a data source, and shows
  progress.
- `web/vview/sites/pixiv/data-sources/search-illusts.js` and `artist.js`: load works for it.
- `web/vview/misc/seen-works.js`: remembers viewed works.
- `DataSource.interruptLoading` is called by `app.js` when navigating to a different search. Without it, the
  app waits for the first page to finish loading before it navigates, which can take a long time here.
- `DataSource.preloadNextPage` is called by `ScreenIllust` to load the next block early.

The mode is stored in the URL hash (`#ppixiv?popsort=hybrid` or `popsort=crawl`, and `order=popular` for
artists), along with `rank=day` or `rank=view` and `hide-seen=1`.

## Rate limiting

Pixiv limits requests by IP, so all tabs share one limit through `localStorage`
(`ppixiv-bookmark-count-rate`): at most 10 count requests per second. Being limited slows requests
down, and 5 failures in a row stop them for a minute. This doubles up to 20 minutes if it keeps happening.
Results are still shown while requests are stopped, but works without a cached count are sorted by tag.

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
