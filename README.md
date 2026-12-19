# FoodGuessr

A geography game for hungry people. Look at a photo of a dish, pick the country it comes from on the world map, and score up to 5,000 points a round. Ingredients and a description are available as hints, at a cost.

Play it: https://yuchenfany.github.io/foodguessr/

## Run locally

It is a static site with no build step. Serve the folder, since the game loads its data with `fetch`:

```sh
python3 -m http.server 8000
```

## Add or change dishes

1. Edit `tools/dishes.source.json`. Each dish names its English Wikipedia article (`wiki`), the accepted countries as ISO 3166-1 numeric codes (`countries`), and the text shown in the game. Set `file` to use a specific Wikimedia Commons photo instead of the article's lead image.
2. Run `node tools/fetch-images.mjs`. It downloads the photos into `img/` and writes `data/dishes.json` with author and licence credits.

## Credits

Photos come from Wikimedia Commons under their respective licences; each is credited in the game after its round and in `data/dishes.json`. Country shapes are from Natural Earth via `world-atlas`. Map drawing uses D3 and TopoJSON.
