# Pexels: the original rendition, with or without the API key

Two routes, both useful. The first is what the pipeline does. The second is for a lane with no
API key of its own, and it returns the same full-size file.

## 1. Through the API (what `scripts/assets.js` does)

```
GET https://api.pexels.com/videos/search?query=<enc>&orientation=landscape&size=large&per_page=80
    Authorization: <PEXELS_API_KEY>          (bare key, no "Bearer")
```

The response's `videos[].video_files[].link` is the file to download, and that download carries no
auth header at all: `const clip = await fetch(file.link)`. A pexels.com page URL is never fetched -
it appears only as a log label (`sourceUrl: video.url`).

## 2. The original photo, with no key at all

Every Pexels photo has an id, and the id alone addresses the original:

```
https://images.pexels.com/photos/<id>/pexels-photo-<id>.jpeg
```

No query string, no header, no key. The id is the number at the end of the page URL, e.g.
`.../photo/charming-cobbled-street-in-lisbon-s-alfama-36129269/` is id `36129269`.

**The trap.** The photo page's own `<img src>` is
`...?auto=compress&w=1260&h=750&dpr=1`, which is the 1260-pixel-wide rendition. That is where
"only 1280 pixels on the long side, too soft for 1080p" comes from. The difference between the soft
copy and the original is the query string and nothing else.

Measured 2026-12-30: 53 of 53 ids resolved this way, originals from 2736x1824 to 9000x6000.

Attribution is on the photo page (the contributor name sits under the image, or as the alt text of
the avatar image). Licence is the Pexels License for every photo: free for commercial use,
attribution not required - https://www.pexels.com/license/

## 3. Before using a still

- Check the orientation. Many originals are portrait; a 1080p landscape frame needs a crop or a
  different photo.
- Reject legible brands: shop and venue signage, advertising livery on vehicles, operator branding.
  Trams in Lisbon are the usual offender - several carry full-height adverts.
- Check for recognisable faces in close-up.
