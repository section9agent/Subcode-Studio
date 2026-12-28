# Subcode Studio

A CD+G slideshow maker, disc builder and burner for Windows and Linux.

    npm install
    npm start          # run it
    npm run dist       # build an installer for the system you are on
    npm test           # encoder and subcode checks

- `lib/encoder.js` turns pictures into CD+G instructions, `lib/cdg.js` decodes them and handles subcode scrambling, `lib/styles.js` has the picture looks, `lib/disc.js` does imports, disc images and burning.
- `bin/` holds the burning engine. `engine/build.sh` rebuilds it from the cdrdao source.
- Pushing to `main` builds both versions and makes a draft release with the text from `RELEASE.md`.

GPL-2.0-or-later. Coded by Claude & Emmanuel Hoachlander.
