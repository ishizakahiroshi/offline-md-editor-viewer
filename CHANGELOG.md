# Changelog

## 0.6.0 - 2026-12-26

### Security

- Preview: Markdown image maps (`<map>` / `<area>`) are no longer rendered, and `area` links go through the same link handling as other links. Clicking an image area could leave the app page without checking the External links setting.
- Desktop edition: the app window stays on the app page. Navigation to any other page is refused; external links still open in your browser through the External links setting.
- Desktop edition: copying, pasting or dropping files in the folder tree, and moving them across drives, keeps Windows' "downloaded from the internet" mark (Mark-of-the-Web), as Explorer does. On drives that cannot store the mark, such as FAT / exFAT USB drives, files are copied without it as before.
- Desktop edition: updated the bundled `cookie`, `serde_json`, `url` and `tokio` crates to versions with published security fixes. No path from a document to the reported problems was found in this app.

### Added

- Keyboard shortcuts dialog (`F1` or `Keyboard shortcuts` in the command palette) driven by a single shortcut table shared with command palette badges and documented in all README copies, localized in all 13 languages and marking Windows desktop-only shortcuts (`Ctrl/Cmd+W`, `Ctrl/Cmd+PageUp / PageDown`). Added `F6` / `Shift+F6` to cycle keyboard focus across visible panes (folder list, source editor, and preview), restoring the active file row or cursor position and pausing during modal dialogs or IME composition.
- Outline panel in preview-only view: when the source pane is hidden, the outline panel now docks beside the preview so you can jump to headings without reopening the editor. Heading jumps now match rendered headings via the lexer heading map (falling back proportionally when counts differ) and use measured wrapped line positions in the source pane, keeping duplicate headings, underlined headings, and quoted headings accurate.
- Find in preview-only and read-only views: `Ctrl/Cmd+F` (or the find button shown in the preview header when the source pane is hidden) opens the find bar at the top of the visible pane, highlights matches without modifying preview HTML, skips math and UI buttons, and navigates match by match. Replace controls stay hidden in read-only and preview-only views, switching back to the source pane re-searches the source before any replacement, and `Ctrl/Cmd+R` on an empty untitled tab is intercepted so other open documents are not lost.
- `Reopen last session`: open file-backed tabs, the active tab, cursor and scroll positions, and the open folder are remembered per window in IndexedDB (keeping up to 3 recent window sessions while `Remember drafts and open documents` is enabled). On the next launch (when not launched with a file), a persistent notice offers `Reopen last session` (replacing the folder-only notice), restoring the folder, tab order, active tab, and positions; any documents still needing permission remain as per-file buttons and missing files are listed without blocking the rest. On Desktop, exit confirmation freezes the session snapshot first so documents saved and closed on exit stay in the next session.
- When reopening the previous folder at startup requires permission again (Browser edition) or re-authorization (Desktop edition), a persistent notice now stays visible with a button to reopen that folder (or choose a folder again on Desktop) instead of disappearing after two seconds, even when `Remember drafts and open documents` is turned off. Opening another folder or file first dismisses the notice without overwriting your choice.
- Unsaved edits are automatically backed up locally in IndexedDB (2 seconds after typing stops and every 10 seconds while typing continuously, as well as when the page is hidden) with per-window isolation, a 64 MiB per-document and 100 MiB total limit, and a persistent alert if a backup cannot be written. After an unexpected close or reload, a notice lists unsaved backups from closed windows with `Restore` and `Discard` (showing a first-line snippet for untitled drafts, warning if another window cannot be detected, and showing backups older than 30 days once before removal). Restoring brings the text back immediately without overwriting the original file, compares the saved SHA-256 digest when saving or checking for external edits, and keeps the old backup until a new one is written. Backups are deleted on clean save, `Discard and close`, turning off `Remember drafts and open documents`, or `Clear now`, and are kept on download, `Download and close`, or save failure; renaming or moving files updates their stored draft metadata.
- When another app modifies an unedited open document, returning to the app loads the new content automatically while keeping your reading position (including in preview-only mode after math or local images finish loading) and shows a notice with `Restore previous content` (or `View previous content` while read-only). If a non-empty file is emptied to 0 bytes, the text stays on screen and asks before clearing it. Unsaved documents are never overwritten silently; checks wait while typing with an IME, saving, or viewing a dialog.
- When another app changes a document that also has unsaved edits, a notice lets you `View differences`, `Use new content` (with `Ctrl/Cmd+Z` and `Restore previous content`), or `Save yours as a copy` (suggesting `name (2).ext`). Trying to save shows the same notice with `Overwrite with yours` after confirmation (stopping again if the file changed once more, and allowing `Undo save` to restore the other app's content). If the original file has disappeared, a notice keeps your text on screen with `Save As`.
- Browser edition: where the browser cannot write to your files (Firefox and Safari, or a page served over `http://` from another computer), `Save`, `Save As`, `Ctrl/Cmd+S` and closing a tab now download the edited document, with the encoding, BOM and line endings you chose. Before, these buttons stayed disabled and the text could not be taken out as a file. A notice at the start gives the reason and stays until you dismiss it. The status bar shows the time of the download and that the original file has not changed. The document still counts as unsaved, because the page cannot tell whether the file was received.
- `Undo save`: after a save, one click puts the file back to how it was before that save. The text on screen stays as unsaved text, so you can go on and save again. The button is next to the time in the status bar and in the command palette; when the status bar is not on screen, a notice shows the time with the button. If another app has changed the file since the save, nothing is written and the reason is shown. Not available for a new file, for a file that was empty before the save, or in the browser edition after `Save As` over a different file, whose earlier content the browser has already removed.
- Close a document tab with a middle click.
- Print / PDF from the preview header or with `Ctrl/Cmd+P`: the rendered Markdown is printed as a clean page with code syntax colors, without the editor around it. The gear next to Print switches to grayscale, enables a dark page and sets the printed text size (70–150%). When the document has a first-level heading, the suggested PDF file name is made from it.
- Math in the preview: TeX written as `$...$` (inline) or `$$...$$` (display) is typeset by a bundled copy of MathJax 3.2.2, without any network access. Markdown escapes and emphasis do not change the TeX, prices such as `$5 and $10` and an escaped `\$` stay text, and math inside code stays literal. TeX in a document cannot load files, create links, or put styles, classes or ids on the page (MathJax's ui/safe extension, `\require` removed, MathJax menu off). Copying a selection keeps the TeX source, and printing keeps the typeset formulas. Turn off the Math typesetting setting to show the TeX source as text.

### Changed

- Updated `How to use` (removing the `(README)` suffix and moving the `(EN)` badge to the detailed view only) so opening it first displays a concise 5-topic user guide (`Open`, `Write`, `Save`, `Find`, `Print`) localized in all 13 languages without npm/setup instructions, tailoring the `Save` section to direct-save browsers, download-only browsers, or the Windows desktop edition, with footer buttons to open `Keyboard shortcuts (F1)` and switch to/from the full `Detailed guide` README. Added `break-inside: avoid` to printed table rows so table rows do not split across PDF/printed page breaks.
- Improved visual accessibility and typography across all themes, font sizes, and languages: replaced hardcoded error, selected line-number, and drop-zone colors with theme-aware contrast variables achieving at least 4.5:1 contrast in dark, blue, and light themes; scaled every UI font size (and fixed control heights) with `--app-font-scale` so `Extra large` enlarges all labels, metrics, selects, and dialogs without clipping; and separated language-specific `--ui-font` stacks (using `Segoe UI` for Latin/Cyrillic/Vietnamese, `Microsoft YaHei` for Simplified Chinese, `Microsoft JhengHei` for Traditional Chinese, `Malgun Gothic` for Korean, and keeping the Japanese stack) from the invariant document font (`--doc-font`) used in the preview and guide.
- Local images inside an opened folder now support JPEG, GIF, and WebP in addition to PNG (with magic-byte signature verification). Images that cannot be displayed now show an inline placeholder with the localized reason (missing path, unsupported/unreadable image, remote image blocked, or an `Open folder` button starting near the current file that reloads failed images automatically once the folder is opened) without flickering on re-render or leaking placeholder text into Markdown copy, plain-text copy, print, or preview find. Inline base64 data-URL images no longer trigger the single-line preview pause limit (rendering both text and images up to 8,000,000 total base64 characters, and rendering text without images beyond that limit).
- Relative local links now open files inside collapsed subfolders (expanding intermediate folders and highlighting the target row in the file list), resolve relative to the owning document even after selecting another folder in the list, keep `%`-containing filenames working, and display distinct messages when a file is missing (with its name), outside the opened folder, or unreadable. Opening a folder now automatically links already-open documents inside it (preserving wider image roots so `../` images keep loading after opening a subfolder), and clicking a relative link without an opened folder shows a persistent notice with an `Open folder` button.
- Truncated long filenames in the middle across document tabs, the file list (folders and files), the editor header, and the tab dropdown so the distinguishing last 14 characters remain visible (right-aligned when narrower) without breaking grapheme clusters or altering full text for copying, tooltips, or screen readers, and widened the active tab's maximum width from 260px to 380px.
- Kept the active document tab visible inside the tab strip without scrolling the whole page (preserving horizontal scroll position and tab focus across re-renders and window resizes), switched closing a tab to activate its right neighbor (or left neighbor when closing the last tab), reused an existing untouched empty untitled tab instead of spawning duplicates on repeated `+`/`New` clicks (while guarding mid-load files, 0-byte files, and cleared named files), and assigned the smallest unused untitled number.
- Improved status toast readability and accessibility: normal messages now stay visible for 4–12 seconds based on length (120 ms per character, with warnings and errors staying at least 10 seconds), dismiss immediately once you start typing in the editor (while warnings, errors, and action prompts stay visible), position above the bottom status bar when it is shown, exclude the hidden close button from `Tab` order, and announce normal vs. warning/error messages through dedicated polite and assertive `aria-live` regions without duplicating persistent notices.
- Fixed context menu item hiding so unavailable actions (such as rename, delete, copy, paste, or create inside dropped folders without filesystem handles) are never shown and menus with no valid actions do not open. Updated the outline, diff, and recent-files close buttons to name the panel or dialog they close, and localized the guide and status toast close buttons across all languages.
- Unified all modal dialogs onto a shared stack that marks background content `inert`, keeps `Tab` cycling inside the active dialog, blocks background shortcuts (`Ctrl/Cmd+F/H/R/W/S/P`, `Ctrl/Cmd+PageUp/PageDown`, `F2`) while a dialog is open, closes only the topmost layer per `Escape`, and restores focus (with editor selection intact) to the previous workspace element or updated file-list row on close, rename, delete, and new-file creation.
- Moved the line-wrap toggle into the editor status bar with unabbreviated labels, allowed the header file name to shrink first, replaced the abbreviated `R / E / W:OFF` fallback with an overflow `…` menu for Read/Edit mode switching, added Read/Edit and line-wrap toggles to the command palette, and kept the `Exit focus mode (Esc)` button label visible across desktop window widths.
- Saving no longer asks whether to overwrite the original file: `Ctrl/Cmd+S` saves and you can keep typing. The left end of the status bar shows `● Unsaved` or `✓ Saved` with the time; when the status bar is not on screen, a message or a notice says so instead. The app still asks when the encoding cannot hold a character, when saving over another file that already has content, and when the save history cannot be written, and it now also asks before saving a file with characters it could not read. A file changed by another app is still not overwritten.
- `Tab` in the text now indents it, and `Shift+Tab` takes the indent back; list items and selected lines move by one level. Before, `Tab` moved to the encoding list in the status bar, where the next letter you typed could re-read the whole file in another encoding. To leave the text with the keyboard, press `Esc` and then `Tab`.
- Choosing another encoding in the status bar no longer re-reads the document at once. A window first shows how the text reads in that encoding, how many characters cannot be read and, for `Auto`, the encoding that was detected. The document changes only when you press `Re-read with this encoding`.
- npm launcher: the minimum supported Node.js version is now 22 (`engines.node` raised from `>=18` to `>=22`). CI runs the launcher tests on Node.js 22 and 24.
- Document tabs line up with the bottom border of the document bar, the tab strip no longer shows a vertical scrollbar, and the new-tab button is square. The app menu selects and toggles no longer sit in pill-shaped frames, and Save history uses the same icon and text layout as the other menu actions.

### Fixed

- Fixed missing diacritics and ASCII-fallback spellings across German (`ä/ö/ü/ß` such as `Öffnen`, `schließen`, `für`), Brazilian Portuguese (`ã/õ/ç/á/é/í/ó/ú/à` such as `não`, `configurações`, `prévia`, `código`), Spanish (`mayúsculas`, `Expresión`, `búsqueda`, `válida`, `código`, `configuración`, `codificación`, `menús`, `descartarán`), French (`Réinitialiser`, `paramètres`, `Échec`, `Préc.`, `régulière`, `affichés`, `accède`, `bloqués`, `conçue`, `établir`, `réseau`, `désactivés`, `défaut`), and Italian (`Densità`, `è progettata`).
- Settings menu, print settings popover, and context menus now stay within the viewport with vertical scrolling when needed instead of clipping bottom actions on shorter or narrower windows. On stacked or short viewports (such as 200% browser zoom), the toolbar and status bar stay single-row, low-height viewports hide secondary chrome to keep editor lines visible, and opening or switching documents automatically scrolls the stacked layout to the active document pane.
- The find/replace bar now docks as an opaque top row above the editor text instead of floating over the first lines, so matches on line 1 stay uncovered and text no longer bleeds through behind the bar.
- Typing in long documents (thousands of lines) is now immediate instead of blocking on every keystroke: only changed source highlight lines (with code-fence propagation) and visible line numbers update synchronously, while byte/word counts, outline refresh, search match re-highlighting, `[EOF]` measurement, and scroll-sync anchors run 150 ms after typing pauses, and preview rendering adapts its debounce (150–1,000 ms) to document render time. Pressing Next/Previous or Replace immediately after typing refreshes matches first so stale offsets are never replaced.
- Source line numbers now stay aligned with wrapped lines from the first line to the last across outline toggles, splitter drags, preview toggles, and window resizes (by measuring directly from per-line source highlight elements, virtualizing visible line numbers, and observing editor/preview width changes). Plain text files, documents over 120,000 characters, and documents over 300,000 characters no longer turn source text invisible while searching, and hidden editor mirror layers no longer capture keyboard `Tab` focus.
- Desktop edition: a junction folder chosen in the Open folder dialog now opens. When a chosen folder cannot be opened, an error is shown instead of an empty folder.
- Desktop edition: files whose names are close to the 255-character limit can now be saved over.
- Desktop edition: remembered folders on a drive or share that is not available at startup are kept, so they open again once it is back.
- Desktop edition: regular-expression search works again. The desktop Content Security Policy now allows the `blob:` worker it runs in (`worker-src blob:`, replacing the `worker-src 'none'` added in 0.3.0); `child-src 'none'` is unchanged.
- Desktop edition: the bundled page now allows the app's local IPC endpoint in its own Content Security Policy, so opening and saving large files no longer goes through the slower fallback channel.
- Browser edition: moving, copying, pasting, renaming and dropping files in the folder tree no longer loads each whole file into memory first. A rename whose write fails removes the empty file it created and keeps the original.
- Copying part of a paragraph as Markdown now escapes `<` and `&`, so text such as `<br>` or `&copy;` stays literal where you paste it.
- Browser/desktop shared UI: the editor layout no longer collapses to a few lines of height with the rest of the window left empty when no file (or only a short document) is open. `.app` uses `grid-template-rows: auto auto minmax(0, 1fr)`, but when `#currentDocumentBar` is `display:none` the grid auto-placement moved `.layout` into the auto-sized second row and left the flexible third row empty, so the panels sized to their content instead of filling the viewport. `.layout` is now pinned to the third row explicitly.
- The replace button tooltip now reads `Ctrl/Cmd+H` in all thirteen UI languages, matching the command palette. Previously the toolbar tooltip showed `Ctrl/Cmd+R` while the palette showed `Ctrl+H` for the same action. Both keys still work, as documented in the README copies; only the displayed label is unified.
- Light theme: code block syntax highlighting no longer uses the dark-oriented GitHub Dark token colors. Only `hljs-github-dark.min.css` is bundled, so token colors (for example `const` in pinkish red) clashed with the light background. The highlight.js GitHub light palette is now applied as CSS overrides when the light theme is active, without adding another vendored file.
- The character count in the status bar now counts Unicode code points instead of UTF-16 code units, so characters outside the Basic Multilingual Plane (emoji such as `😀`, some rare kanji) count as one character instead of two.
- The find/replace bar stays above the editor text, so its buttons can be clicked again. While a search is active the editor caret stays visible, and typing no longer selects the next match, which made the following keystroke replace it.
- Added `Remember drafts and open documents` toggle and `Clear now` button in Settings so you can disable or clear local recovery data (drafts, recent files, last session, and last folder) on this computer while keeping save history, heading bookmarks, settings, and original files; turning it off stays off even after `Reset settings` and syncs across open windows.
- Recent files now record every opened and saved file (up to 15, deduplicated) in IndexedDB with its file handle so clicking an entry reopens the exact file directly without searching only the current folder or popping up a file picker on failure. Missing or unauthorized items show inline `Remove from list` / `Choose again` actions inside the list, and renaming or moving a file or folder updates the stored entries in both Browser and Desktop editions.
- Opening a bookmarked document from a reopened folder now links the tab to the active folder tree so it highlights in the list and stays linked across renames; `Reset settings` also clears stored recent/session records while keeping unsaved drafts.
- Browser edition: pasting a copied folder into itself after opening that folder is refused; before, it kept copying its own output. A folder in another opened tree that has the same path as the copied one is accepted again.
- Browser edition: choosing the open file again in `Save As` now saves your text. Before, the save was refused and the file was left empty, because the browser empties the chosen file before the app writes to it. If another app changed the file in the meantime, the app asks before overwriting it and leaves that app's content in place when you cancel. While the dialog is open, a note says that the earlier content of any other chosen file is not kept.
- When a save fails, the message now names the cause in the chosen language: writing is not allowed, another app is using the file or it is write-protected, the original file cannot be found, there is not enough free space, or another app changed the file. Before, it was an English message from the browser or Windows, or a Japanese one in the desktop edition whatever the language. Pressing `Ctrl/Cmd+S` again while a save is still running no longer shows an error: what you typed in the meantime is saved as soon as the first save ends. `Save As` and `Save and close` wait for it, too.
- A failed save is now shown above the text and stays there until you dismiss it or save successfully. `Save again` and `Save As` are on the message, and the browser's or Windows' own error text is under `Details`. Before, the message disappeared after 10 seconds. When a tab in the background cannot be saved while closing, its document comes to the front with the message.
- Saving as EUC-JP or ISO-2022-JP now also asks before writing a character that a browser cannot read back, such as `〜` (U+301C) in EUC-JP or `é` in ISO-2022-JP. Before, the file was saved without a word and the character was broken (`�`) when you opened it again.
- Saving while the app asks whether to read the file again with another encoding now keeps the document's own encoding. Before, the file was written in the encoding you were only considering.
- Desktop edition: when the open file has been deleted, choosing the same place in `Save As` now creates it again instead of being refused.
- In the eleven languages other than English and Japanese, the dialog shown when closing an unsaved tab, the command palette, recent files, unsaved changes, the outline, focus mode, the character, word and reading-time counts, and the license window are translated. They were shown in English before. The three theme commands in the palette are still in English.
- In the folder tree, `F2`, `Ctrl/Cmd+C` and `Ctrl/Cmd+V` now act on the row that has the keyboard focus, and the rename dialog and the copy message show its name. Before, they acted on the open document, so pressing `F2` on another file renamed the document you were editing. Opening a folder with `Enter` keeps the focus on that folder.
- Browser edition: renaming or moving an open file in the folder tree keeps the document and `Undo save` linked to the new file even after rescanning the folder or when the file was opened with `Open File`, so `Ctrl/Cmd+S` continues to save without failing. Desktop edition: `Undo save` also follows a renamed or moved previous file.
- In the table editor, pressing `Esc` or `Cancel` after editing a cell now asks inside the window before discarding changes, and pressing `Esc` again keeps the edits in place. The `OK` and `Cancel` buttons stay visible at the bottom while scrolling a large table.
- The unsaved-changes diff window now compares edits past line 2,000 by trimming matching start and end lines first, reports how many lines were not compared when the remaining range exceeds 2,000 lines, treats CRLF files without edits as unchanged, and clears the "No differences" message when reopened after editing.

## 0.5.0 - 2026-11-25

### Added

- Search the text of files in the open folder. Results show the relative path and take you to the match.
- Bookmark headings and return to them after reopening a document.
- Adjust preview reading width and line spacing independently of pane zoom.
- Enable history per document to keep up to ten pre-save versions for seven days, within a shared 100 MiB limit. Open a previous version in a separate tab.
- Edit Markdown tables cell by cell.
- Insert PNG images into the document folder and preview them locally.
- Check local links, images and heading references before sharing a document.
- Print the document from a dedicated preview or save it as a PDF through the print dialog.
- Copy a preview selection as Markdown or formatted text. Plain-text destinations receive the displayed text.

### Fixed

- Preserve BOM and line-ending choices when switching tabs. Speed up rendering documents with many identical headings while keeping their anchor names.
- On Windows, keep the source folder intact when a cross-drive move encounters a link or junction. Check permission on the parent folder before listing its files.
- Stop distribution builds if npm or Tauri fails and use the selected tag's launcher when retrying npm publication.

## 0.4.2 - 2026-09-23

### Security

- Middle-clicking a link in the preview no longer bypasses link handling. Only the left-click path was intercepted, so a middle click could open an external link in a new tab even when external links were disabled, or send a relative link to the browser instead of the app. Middle clicks now go through the same handling as left clicks.
- Desktop edition: launching the app with a relative `.md` path (for example from a command prompt in the file's folder) now resolves the path against the current directory before authorizing its folder, and rejects a symlink or junction there the same way the other entry points do. Previously the parent folder came out empty, so the folder was never authorized and the file could not be read.
- Desktop edition: file commands now operate on the canonical path returned by the workspace check instead of the raw path passed from the page, so the path that was checked and the path that is read, written or deleted are the same.
- CI: the Microsoft Store workflow passes the tag and secrets to its scripts through environment variables instead of expanding them into the script text, and checks the downloaded exe against the release's `SHA256SUMS.txt` before packaging it.

### Changed

- Saving in Shift_JIS, EUC-JP or ISO-2022-JP now asks for confirmation when the text contains characters that encoding cannot represent (emoji, `〜` U+301C, `—` U+2014 and similar). Those characters used to be replaced with `?` without any warning, and the loss was only noticed after reopening the file. Cancelling leaves the file untouched.

### Fixed

- When source and preview scroll together, scrolling up no longer stops short of the top of the document and bounces back. The source side counted headings differently from the Markdown parser, so source and preview headings were paired with the wrong partners, and each pane's scroll echoed back into the other. Headings are now taken from the parser, the echo of a programmatic scroll is ignored by value, and reaching the top or bottom of one pane moves the other pane to its top or bottom.
- Lines starting with `#` inside a fenced code block (for example shell comments) no longer appear in the outline.
- Measuring line heights with word wrap on no longer freezes the editor for seconds on long documents. Rows are now added in one step and measured afterwards, instead of forcing a layout for every line.
- Editing a very large document no longer risks running out of memory through the undo history. Each keystroke stores a full copy of the text, so the number of kept steps now shrinks as the document grows (200 up to 100,000 characters, down to 5 above 5,000,000).
- When a search has more than 2,000 matches, the disabled Replace all button and the match counter now explain why in a tooltip.
- CI: GitHub Actions dependencies were updated, and Dependabot now also watches the desktop app's Cargo and npm dependencies.

## 0.4.1 - 2026-09-13

### Security

- Desktop edition: bind app-owned filesystem `invoke` commands to an allowlist of workspace roots authorized by OS file/folder/save dialogs, launch argv, or drag-drop. Paths outside those roots are rejected for read/write/list/delete/rename/move/copy and open-in-Explorer. Authorized roots persist under the WebView2 userdata directory so reopening the last folder keeps working without letting the frontend expand the set.
- CI: pin `npm@11.19.1` (was `npm@latest`) in the release npm job, and pin the Rust toolchain channel to `stable-2026-08-20` in validate/release (Actions SHAs were already pinned).

### Changed

- Desktop edition: the first launch after this update has no authorized folders yet, so restoring the last folder is refused once. The remembered path is kept, and the status bar asks you to reopen the folder; reopening it authorizes the folder again and later launches restore normally. Recent files outside an authorized folder need the same one-time reopen.

### Fixed

- Text being typed through an IME (the uncommitted conversion string, for example while typing Japanese, Chinese or Korean) is now visible in the source editor. The syntax highlighting is drawn on a layer above the text box and the text box itself is transparent, but an IME paints its in-progress text into the text box, so the characters were invisible until they were committed and only the IME candidate window showed what was being typed. While a conversion is in progress the text box now paints its own text and the highlight layer steps aside; the highlighting comes back as soon as the text is committed.

## 0.4.0 - 2026-09-09

### Added

- Documents now open as tabs above the editor instead of replacing what you are editing. Each tab keeps its own text, undo/redo history, cursor position and scroll, encoding, BOM, line ending, read-only state and unsaved-diff baseline, so switching tabs never mixes one document's settings into another. `+` opens a new untitled tab; `New` still creates a file inside the opened folder when a folder is open. A tab with unsaved changes is marked (in text and in its accessible name, not by color alone) and closing it asks whether to save, discard, or go back.
- Desktop edition: opening another `.md` from Explorer while the app is running now adds it as a tab in the existing window and brings that window to the front, instead of starting a second copy of the app. A file that is already open just gets its tab selected. Copies of the app placed in different folders stay independent, so a portable copy on a USB drive and an installed copy do not merge into one window. This is implemented with `tauri-plugin-single-instance`, whose exclusion key is derived only from the app identifier; because every edition of this app ships the same identifier, the identifier is extended at startup with a hash of the directory the exe runs from so that different placements do not collide.
- Tabs, and empty space in the tab row, now have a right-click context menu: new tab, close this tab / other tabs / tabs to the right (a multi-close confirms each unsaved document in turn and stops on the first cancel, the same as closing the window), and copy file name / path. Items that need a save location (path, and open in Explorer) are hidden for untitled tabs, and the Explorer item only appears in the desktop edition.
- The path row below the tab bar now has a copy button next to the full path, matching the existing one next to the file name, so the full path can be copied with one click without opening the tab's right-click menu.

### Security

- Added `SECURITY.md` describing how to report a vulnerability privately (GitHub Security Advisories).
- Desktop edition: reject a symlink or Windows reparse point (junction) as the direct target of a filesystem command (read, write, rename, delete, move/copy source, open in Explorer). Directory listing and recursive copy already excluded such entries; this closes the remaining gap where a planted link at the exact path a command operates on could redirect the operation to an unintended file, including the narrow window between listing a folder and later acting on one of its entries.

### Changed

- Closing the window now confirms each unsaved document in turn, offering save / discard / go back per document, and stops the exit as soon as one of them is cancelled or a save fails. Previously a single prompt covered every unsaved document at once. The Browser edition keeps the standard `beforeunload` prompt, because a page cannot show its own dialog and wait for it there.
- Desktop edition: the WebView2 user-data location is now pinned explicitly instead of being derived from the app identifier. Behavior is unchanged for existing installs — this keeps the Microsoft Store edition pointing at the same folder it has always used, so language, theme, recent files and the last opened folder survive the identifier change described above.
- The overwrite confirmation shown when saving over the original file is now the application's own dialog instead of the browser/WebView native confirm. On the Desktop edition it no longer appears as a system prompt titled after the internal host name, and it matches the dialog used everywhere else in the app.

### Fixed

- Changing the character encoding or toggling read-only while a confirmation dialog was open could apply the result to whichever document was active when the dialog closed, rather than the document the question was asked about. Both paths now pin the target document and do nothing if the user switched tabs in the meantime.
- Opening a file through the file association no longer skips the parent-folder tree when another document operation starts while the file is loading. The guard was checking a generation token that belonged to the startup untitled tab rather than to the document being opened. The same defect in the drag-and-drop file path is fixed as well.
- A `.md` handed to an already-running instance can no longer be dropped in the window between the frontend signalling readiness and its listener being registered.

## 0.3.3 - 2026-08-17

### Security

- Updated `serde_with` from 3.20.0 to 3.21.0, resolving GHSA-7gcf-g7xr-8hxj (`KeyValueMap` serialization panics on empty sequence or map entries). This crate does reach the Windows build, through `tauri-utils` (confirmed with `cargo tree --target x86_64-pc-windows-msvc`), so it is compiled into the distributed exe. The panic needs malformed input, and the only inputs on that path are tracked configuration files in this repository, so it was not reachable by an attacker. The version is pinned with `cargo update --precise 3.21.0` rather than a plain update, because moving to 3.22.0 would have added ten transitive crates (the `jiff` and `defmt` families, `portable-atomic`) without fixing anything further. Three crates that are no longer needed (`windows-core` 0.62.2, `windows-result` 0.4.1, `windows-strings` 0.5.1) dropped out of `Cargo.lock` as a side effect.
- `glib` 0.18.5 stays in `Cargo.lock` with GHSA-wrw7-89jp-8q8g (unsoundness in the `Iterator` and `DoubleEndedIterator` impls for `glib::VariantStrIter`) and is accepted as unreachable. It is pulled in only through the Linux/GTK backend (`atk`, `gtk`, `webkit2gtk`, `cairo-rs`) and is not compiled into the Windows build; `cargo tree --target x86_64-pc-windows-msvc` reports nothing at all for `glib`. Upgrading to 0.20.0 needs `gtk` 0.18 to 0.20 across the `tauri`, `tao`, `wry`, and `webkit2gtk` upstream and cannot be done in this repository, so it will be revisited when Tauri bumps `gtk`.
- Updated Windows-reachable `anyhow` from 1.0.102 to 1.0.103, resolving RUSTSEC-2026-0190. No call to the affected `Error::downcast_mut` function was found in the app or its direct reverse-dependency sources, but the patched version is a one-crate precise lockfile update.

### Fixed

- Browser edition: reject files larger than 64 MiB before allocating a full-file `ArrayBuffer`, matching the existing Desktop limit and avoiding an out-of-memory or long-hang path.
- Continue startup with default settings when `localStorage.getItem` is blocked and throws, instead of aborting the entire inline runtime. Existing storage keys and formats are unchanged.
- Make the already-supported Desktop folder-rename path reachable from the context menu and `F2`. The Browser limitation is now stated explicitly in the English/Japanese README copies instead of claiming folder rename support there.
- Added a non-build CI regression check that executes the embedded storage/file-read helpers and verifies the folder-rename edition boundary.

### Changed

- The consistency check that the `Validate` workflow runs now also verifies that `LICENSES/desktop-third-party.txt` was generated from the current `Cargo.lock`. That check previously existed only in a gitignored local script, and it had stopped running after 0.3.0 because an unrelated assertion earlier in the same script threw first, so 0.3.1 and 0.3.2 both shipped a license file whose recorded hash no longer matched. The license text itself was correct in those releases because no dependency was added or removed, but nothing would have caught it otherwise. Note that a version bump alone changes `Cargo.lock`, so the license file now has to be regenerated on every release.

## 0.3.2 - 2026-08-11

### Fixed

- Fixed the Microsoft Store package's broken `.md` association. The tracked MSIX manifest now declares `windows.fileTypeAssociation` for `.md`, and the Store workflow uses the tracked package builder instead of a missing gitignored `scripts/local` script. The builder validates both the staged manifest and the manifest unpacked from the generated MSIX before it can succeed.

### Changed

- Windows desktop edition: the embedded app manifest now declares DPI awareness (`dpiAware=true/PM`, `dpiAwareness=PerMonitorV2`). Previously the app had no DPI declaration and relied on Windows' bitmap-stretching fallback, which the Windows App Certification Kit flags as a warning. This changes rendering behavior on high-DPI displays and multi-monitor setups with different scale factors; verified normal rendering at standard DPI, but multi-DPI/multi-monitor behavior has not been verified on real hardware.

## 0.3.1 - 2026-07-31

### Fixed

- Fixed the app being unusable immediately after launch in 0.3.0. The recent-files, diff, and command-palette overlays were rendered permanently: `.modal-overlay` sets `display: flex` unconditionally, and unlike the other dialogs these three had no `[hidden]` override, so the author stylesheet won over the user-agent `[hidden] { display: none }` rule. Three full-screen overlays stayed on top of the interface and absorbed every click, so no toolbar button, no editor input, and not even the dialogs' own close button or the `Esc` key had any effect. All editions (browser, Windows desktop, npm launcher) share the same HTML and were affected. 0.2.0 and earlier are unaffected.

## 0.3.0 - 2026-07-14

### Added

- Command palette (`Ctrl/Cmd+K` or `Ctrl/Cmd+Shift+P`) that runs most editor actions from the keyboard.
- Heading outline panel for jumping between Markdown headings.
- Zen mode for distraction-free editing (exit with `Esc`).
- Diff view showing unsaved changes against the last saved content.
- Recent files list with a one-click clear option.
- Status-bar text metrics: character count, word count, estimated reading time, and selected-character count.
- Current document bar in the toolbar showing the open file name, with one-click copy.

### Fixed

- Robustness fixes from the July 2026 code audit: the Windows desktop edition no longer flattens the parent folder tree when launched with (or receiving a drop of) a single file; concurrent file loads can no longer finish out of order and display stale content; rejected binary files no longer update the file selection state; creating a file in the browser edition no longer truncates a same-named file created concurrently; a folder copy that fails midway in the browser edition now cleans up the partially copied files; folder copies on the desktop edition exclude Windows junctions/reparse points; short UTF-16 files without a BOM are now detected correctly.
- Partial failures while deleting multiple selected items are now reported with deleted/failed counts instead of being masked by the last success message.
- Deleting the currently open file now also clears the current document name display.
- The "external links blocked" notice is now translated in all 13 UI languages (previously Japanese/English only).

### Changed

- Updated bundled web dependencies: DOMPurify 3.4.12 (fixes two published advisories in 3.4.8 that were not reachable in this app, which uses a single `sanitize()` call without `setConfig()`/hooks) and marked 18.0.6.
- Updated Tauri to 2.11.5 and the `plist` dependency to 1.10.0, which resolves the previously-accepted RUSTSEC-2026-0194 / RUSTSEC-2026-0195 (quick-xml) advisories on the `plist`/macOS-metadata dependency path. A separate quick-xml 0.39.4 instance remains in `Cargo.lock` via `rfd`'s Linux/Wayland file-dialog backend; it is not compiled into the Windows build (confirmed with `cargo tree --target x86_64-pc-windows-msvc`) and is accepted as unreachable.
- Hardened the desktop edition Content Security Policy (added `script-src-attr 'none'`, `worker-src 'none'`, `child-src 'none'`, and related directives).

## 0.2.0 - 2026-07-03

### Added

- npm distribution of the browser edition: `npx offline-md-editor-viewer` (or `npm i -g offline-md-editor-viewer`, Node.js 18+) opens the bundled single-HTML browser edition in the default browser. The npm package is a launcher only; GitHub Releases remains the canonical distribution.

### Fixed

- Robustness fixes from the June 2026 security/quality audits: atomic file creation on the desktop edition (no longer truncates a same-named file created concurrently), fail-closed large-file guard, consistent junction/reparse-point exclusion between deep and shallow folder listings, clearer error reporting for cross-volume moves, and search/replace and encoding-status edge cases in the browser edition.
- Folder tree expansion on the desktop edition no longer fails entirely when a single entry in the folder is inaccessible; the affected entry is skipped instead.

### Changed

- Removed an unused internal desktop command (dead code) to reduce the exposed command surface.

## 0.1.1 - 2026-06-05

### Added

- Markdown preview code blocks are syntax-highlighted with highlight.js 11.11.1 using the bundled GitHub Dark theme.
- Demo video, screenshots, and sample Markdown files were added to make browser and desktop behavior easier to verify before release.
- Windows desktop app now starts maximized.

### Changed

- Updated bundled web dependencies: marked 18.0.5 and DOMPurify 3.4.8.
- Updated Tauri/Rust dependency set and regenerated desktop third-party license data.
- Strengthened release asset generation and verification, including standalone/ZIP hash consistency checks.
- Hardened file/folder create and rename validation for control characters, Windows reserved names, and trailing dots/spaces.

### Fixed

- Fixed rename handling for filenames that contain dots.
- Fixed multi-select deletion so selected folders are deleted together with files and nested selections are not double-counted.

## 0.1.0 - 2026-05-04

### Added

- Initial public release
- Floating find/replace bar in edit mode with next/previous navigation, case-sensitive / whole-word / regex search, single replacement, and replace-all.
- External links setting. `http` / `https` links are blocked by default and open in the browser only after the setting is enabled.
- Local-first Markdown editor and viewer that works fully offline
- Browser edition distributed as a single self-contained HTML file (libraries bundled inline), without any build step
- Windows desktop edition distributed as a portable ZIP (no installer)
- Side-by-side editor and live preview with synchronized scrolling
- Open files and folders, with the last folder remembered between sessions
- 13-language UI with dark / light themes
- Folder list shows nested folders as an expandable tree in both browser and Windows desktop editions
- Windows desktop edition can open a Markdown file passed as a CLI argument, enabling Explorer's "Open with" menu to launch the app with a specific file
- Windows desktop edition supports folder drag & drop: dropping a folder onto the app window opens its file tree, and dropping a single file opens that file
- Release assets are distributed as four files: standalone `offline-md-editor-viewer.html`, standalone `offline-md-editor-viewer.exe`, browser ZIP, and Windows desktop portable ZIP. SHA-256 checksums are published for all four assets, and CI verifies that the HTML inside the browser ZIP matches the standalone HTML and that the exe inside the desktop ZIP matches the standalone exe.
- About dialog exposes a "Show full license texts" link that reveals the application MIT license, the bundled web dependency licenses (marked, DOMPurify, encoding-japanese, Feather Icons), and — in the Windows desktop edition — every Tauri / Rust crate license statically linked into the exe. Desktop-side license texts are generated from `Cargo.lock` via `cargo-about`.
- Windows desktop release builds embed the same single HTML used by the browser release (via a staging directory and `apps/desktop/src-tauri/tauri.release.conf.json`), keeping both editions byte-identical at the frontend layer.
