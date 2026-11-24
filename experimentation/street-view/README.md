# Street view + live distance for narrated places (experiment)

One page showing every place narrated in a block's story with its Apple Look Around image,
distance and walking time, all updated together from one position. Not in the app.

Run (needs the Mac, uses the server's tours.sqlite and Apple Maps through MapKit):

    bun experimentation/street-view/server.ts   # then open http://127.0.0.1:8790

Buttons: Simulate walk (walks the block outline at 5x walking pace), Use my location
(browser GPS), Apple walking routes (real Apple Maps walking distance for every place,
refreshed after moving 40 m).

## Findings (24 Nov 2026, Mac, Copenhagen Botanical Garden block, 11 narrated places)

- Look Around: all 11 places had imagery. 10 came from the Apple place id; 1 (Tubal-Cain)
  had no scene for its place and fell back to Look Around at its coordinate.
  Streets narrated without an Apple id (e.g. Hovedvagtsgade) also work by coordinate.
- Image cost: ~1.4-12 s each first time (helper runs 3 at a time; 11 images took 22 s),
  ~3 ms once cached. In the app these would be prefetched with the guide, not on view.
- Live distance: one fix updates all 11 distances, walk times and arrows in ~0.1 ms.
  Straight line is cheap and instant; it can run on every GPS fix.
- Apple walking routes: ~250-410 ms each, all 11 in parallel in under a second.
  Real routes were 1.3-2x the straight line here (garden paths, walls), so the
  straight-line estimate (x1.25) undercounts. Fetch Apple routes occasionally
  (every ~40 m) and use them for the time, straight line only between refreshes.
- On iPhone the native equivalents exist: MKLookAroundSceneRequest +
  MKLookAroundSnapshotter / LookAroundPreview, and MKDirections for ETAs.
  Apple throttles MKDirections, so many places per refresh needs to stay modest.

Not tested: on an iPhone, Apple's rate limits over a long walk, battery cost.

## iOS test app (ios/StreetViewLab), separate from the Realtime Tours app

Native SwiftUI + MapKit. Cards show a Look Around preview and the live distance. Tapping one
opens Apple's interactive Look Around (drag to look around, tap the street to move), the
story line, a Directions button that draws Apple's walking route in an in-app map with the
walking time, Open in Apple Maps, and an X to come back. Walking time appears only there.

    cd experimentation/street-view/ios && xcodegen generate
    xcodebuild -project StreetViewLab.xcodeproj -scheme StreetViewLab -destination 'name=iPhone 17' -derivedDataPath build build

Apple Maps itself cannot be embedded like an iframe; this uses the same MapKit pieces
(Look Around, maps, walking routes) inside the app. Places come from ios/StreetViewLab/places.json
(Copenhagen Botanical Garden block). Several places share one coordinate in the data, so they
show the same view.
