# Quarry Go Inbox file (for desktop Quarry)

Quarry Go's Inbox tab saves links and pictures found on the phone. **Send** shares one JSON file that the user saves into
**Quarry Sync › phone › actions**, next to the Sort action files.

**File name:** `inbox-<phoneId>-<unix ms>.json`. Each file is new; nothing is ever overwritten.

```json
{
  "version": 1,
  "kind": "inbox",
  "phone": "p-…",
  "time": "2026-12-05T09:30:00",
  "items": [
    { "kind": "link",  "url": "https://pin.it/4zdj8772l", "saved": "2026-12-05T17:28:11.000Z" },
    { "kind": "image", "name": "IMG_4512.PNG", "type": "image/png",  "saved": "…", "data": "<base64>" },
    { "kind": "video", "name": "clip.MOV",     "type": "video/quicktime", "saved": "…", "data": "<base64>" }
  ]
}
```

## What desktop Quarry should do

1. Pick up `inbox-*.json` files in `phone/actions`. They are told apart from Sort files by `"kind": "inbox"`.
2. Open the usual multi-item **import picker**, which needs Import all plus "are you sure".
   - Links go through the normal pasted-link import. Short links such as `pin.it` resolve as usual, and Pinterest video pins come in as videos.
   - Images and videos are decoded from `data` and imported as local files.
3. New items with no home go to **Unsorted**, the same as kept Sort posts.
4. After the picker closes, whether it imported or was cancelled, move the file to `phone/done` (or mark it handled), so it isn't offered again.
