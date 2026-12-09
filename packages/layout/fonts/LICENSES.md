# Font licences

These fonts are used by `@amusendame/beakblock-layout` to measure text (ADR-6). They are fetched
by `pnpm --filter @amusendame/beakblock-layout fetch-fonts` and are not committed to git.

| Family | Files | Licence | Source |
|---|---|---|---|
| Carlito (Calibri-compatible) | Carlito-Regular, -Bold, -Italic, -BoldItalic (.ttf) | SIL Open Font License 1.1, see `licenses/Carlito-OFL.txt` | https://github.com/google/fonts/tree/1179807583d55291a13604e30b6affd988d08bb4/ofl/carlito |
| Caladea (Cambria-compatible) | Caladea-Regular, -Bold, -Italic, -BoldItalic (.ttf) | SIL Open Font License 1.1, see `licenses/Caladea-OFL.txt` | https://github.com/googlefonts/caladea/tree/336a529cfad3d103d6527752686f8331d13e820a/fonts/ttf |
| Liberation Sans, Serif, Mono (Arial, Times New Roman, Courier New) | 12 .ttf files | SIL Open Font License 1.1, see `licenses/Liberation-LICENSE.txt` | https://github.com/liberationfonts/liberation-fonts/releases/tag/2.1.5 |

The Liberation LICENSE file (release 2.1.5, stored as `licenses/Liberation-LICENSE.txt`) states the
SIL Open Font License 1.1. The Carlito and Caladea OFL texts are stored alongside it.

Under the OFL the licence text must accompany any redistribution of the font files, so keep
`licenses/` with the `.ttf` files whenever they are copied into a distribution. The files here are
unmodified upstream binaries. The OFL reserves font names for some of these families; a modified
version must not reuse them.
