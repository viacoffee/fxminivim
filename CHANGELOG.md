# Changelog

## [1.1.0] - 2026-12-24

### Changed

- Dim the letters already typed in matching hint labels.
- Open hints immediately: hint colors are read once per page and updated when settings change, instead of on every `f`/`F` press.
- Derive hint borders from the hint background color, so custom colors get a matching border instead of the default yellow or blue one.

### Fixed

- Let custom comboboxes, listboxes, and dropdown triggers handle typing and Escape without firing navigation shortcuts, including widgets inside shadow DOM.
- Cancel pending link hints when focus moves into a custom select.

## [1.0.0] - 2026-10-13

### Added

- Settings page with native color pickers for `f` and `F` hint text and background colors, preserving existing colors as defaults.
- Light and dark color scheme support for the settings page.

### Changed

- Reuse hint target rectangles when positioning labels to avoid duplicate geometry measurements.
- Remove stale/redundant code comments about hint labels and search limits.

### Fixed

- Ignore keyboard commands during IME composition while keeping search-input propagation shielding.
- Close the search bar when its input loses focus so page inputs handle keyboard events normally.
- Dismiss hints when typing in a focused editable without blocking input or activating a link.
- Activate hinted checkboxes, radio buttons, and input buttons instead of only focusing them.
- Preserve context-sensitive Unicode lowercasing in searches, including Greek final sigma, while retaining original text offsets.

## [0.1.2] - 2026-09-15

### Changed

- Blue hint labels for `F` background-tab actions.

### Fixed

- Ignore synthetic keyboard events from pages.
- Process the next non-`g` key normally after a pending `g`.
- Cap search matches within large individual text nodes.
- Preserve text offsets for Unicode case-insensitive searches.

## [0.1.1] - 2026-08-27

### Added

- `F` to open a hinted HTTP(S) link in a background tab next to the current tab.
  - `F` falls back to normal activation for elements without an HTTP(S) URL, such as buttons and `[role=link]` divs.

## [0.1.0] - 2026-08-03

### Added

- Initial release.
