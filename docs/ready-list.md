# Quarry ready list (`.quarrylinks`)

A ready list is one file of links for Quarry to bring into its library. Two apps write it:

- **The X likes app**, for your keeps.
- **Quarry Go's Inbox**, for links saved on the phone (from Phase 3 of the roadmap).

Desktop Quarry reads it. The same file works on the work PC and on the personal PC, which you carry it to by hand.

## The file

- **Name:** anything, ending in `.quarrylinks`. The usual name is `Quarry ready list 2026-12-08.quarrylinks`.
- **Content:** UTF-8 JSON.

```json
{
  "quarrylinks": 1,
  "made": "2026-12-08T10:45:00-08:00",
  "from": "X likes app",
  "items": [
    { "url": "https://x.com/someone/status/1866000000000000000", "saved": "2026-12-07T21:14:00-08:00",
      "source": "X", "author": "someone", "title": "", "note": "" },
    { "url": "https://pin.it/4zdj8772l", "saved": "2026-12-05T09:28:00-08:00", "source": "Pinterest" }
  ]
}
```

- `quarrylinks` is the format version, which is 1 for now. Refuse a file with an unknown version, and say so plainly.
- `url` is the only field an item must have. The other item fields are optional hints. Whatever the downloader finds wins over them, and they only fill gaps.
- Items appear in the order you saved them, newest first.
- A list can always be written again: one file can hold everything kept so far, not just what's new.

## Importing (desktop Quarry)

1. **Ways in:**
   - Double-click the file. Register `.quarrylinks` for Quarry only, the same way the `quarry://` links are registered. This never touches the default media apps.
   - Drop it on the Quarry window.
   - Paste its path into the Add bar.
2. **Check before downloading.** Match every link against the library first, using the same "already in your library?" check that adding a link does. Match on the post link, with these made equal: `twitter.com` and `x.com`, `mobile.` and `www.` prefixes, and tracking query strings. A short link such as `pin.it` can't be matched until it's resolved, so it goes through, and the normal duplicate check after the grab catches it.
   - **Already in the library:** skip it and count it.
   - **Removed by you** (the `removed` table, `was_removed`): skip it. Show it under "N you removed", collapsed and unticked, so you can bring something back on purpose.
3. **Show what's left in the import picker,** the same picker used for a board with many posts: tick what you want and press Import ticked, or press Import all, which asks first.
4. **New items go to Unsorted.** In the picker heading, name where they came from (`from`), for example "From X likes app · 14 new".
5. **Importing the same file again** must add nothing. The picker says "Nothing new: 12 already in your library, 3 you removed".
6. **Afterwards, the file is left where it was.** It belongs to the person, and they may carry it to the other PC.
