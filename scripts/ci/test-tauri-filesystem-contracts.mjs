import assert from "node:assert/strict";
import fs from "node:fs";

const rustPath = new URL("../../apps/desktop/src-tauri/src/lib.rs", import.meta.url);
const htmlPath = new URL("../../apps/browser/offline-md-editor-viewer.html", import.meta.url);
const rust = fs.readFileSync(rustPath, "utf8");
const html = fs.readFileSync(htmlPath, "utf8");

function requireText(source, text, label) {
  assert.ok(source.includes(text), `${label}: missing ${text}`);
}

function functionSection(source, name, nextName) {
  const start = source.indexOf(`fn ${name}`);
  assert.notEqual(start, -1, `function not found: ${name}`);
  const end = nextName ? source.indexOf(`fn ${nextName}`, start + 1) : source.length;
  assert.notEqual(end, -1, `next function not found: ${nextName}`);
  return source.slice(start, end);
}

const readSection = functionSection(rust, "desktop_read_file_bytes", "atomic_write");
requireText(readSection, "fs::File::open", "bounded file read");
requireText(readSection, "read_bounded(file, initial_size, MAX_FILE_BYTES)", "bounded file read");
requireText(rust, "reader.take(max_bytes.saturating_add(1))", "bounded reader upper bound");

const renameSection = functionSection(rust, "desktop_rename_file", "is_cross_device_error");
requireText(renameSection, "rename_without_replace", "rename no-clobber");
requireText(rust, "fn move_without_replace", "Windows move primitive");
requireText(rust, "MoveFileExW", "Windows move primitive");
assert.doesNotMatch(rust, /MOVEFILE_REPLACE_EXISTING/, "move primitive must not enable replacement");

const moveSection = functionSection(rust, "desktop_move_entry", "desktop_delete_file");
requireText(moveSection, "move_without_replace", "same-volume move no-clobber");
requireText(moveSection, "move_across_devices", "cross-volume move fallback");
requireText(rust, "unique_temp_sibling", "owned move temporary");
requireText(rust, "copy_file_no_replace", "copy no-clobber");
assert.doesNotMatch(rust, /fs::copy\s*\(/, "filesystem copies must claim destinations atomically");
// Copies and cross-drive moves must keep the Mark-of-the-Web (Zone.Identifier stream).
const copyFileSection = functionSection(rust, "copy_file_no_replace", "copy_dir_recursive");
requireText(copyFileSection, "read_zone_identifier(source)?", "copy keeps the download mark");
requireText(copyFileSection, "write_zone_identifier(destination, mark)?", "copy keeps the download mark");
requireText(rust, "copies_and_cross_volume_moves_keep_the_download_mark", "download mark unit test");
// A destination without alternate data streams (FAT/exFAT) still receives the copy, as before.
requireText(rust, "Err(err) if volume_lacks_streams(&err) => return Ok(()),", "copy to a volume without streams");
requireText(rust, "copies_to_a_volume_without_streams_are_made_without_the_mark", "volume without streams unit test");

requireText(rust, "truncated: bool", "listing truncation contract");
requireText(rust, "warnings: Vec<String>", "listing warning contract");
requireText(rust, "collect_markdown_files_inner(&path, state, depth + 1)?", "recursive listing errors");
requireText(rust, "modified: modified_millis(&entry_path)", "shallow modified metadata");
requireText(html, "normalizeTauriDirectoryListing", "frontend listing normalization");
requireText(html, "reportTauriListingWarning", "frontend partial listing warning");
requireText(html, "Number(e.modified || 0)", "frontend modified metadata");

requireText(rust, "fn inspect_drag_drop_path", "desktop drop inspection");
requireText(rust, "fs::symlink_metadata(path)", "desktop drop link inspection");
requireText(rust, "FILE_ATTRIBUTE_REPARSE_POINT", "desktop reparse rejection");
requireText(rust, '"rejected": rejected', "desktop drop rejection payload");
requireText(html, "getTauriDropRejectionMessage", "frontend drop rejection reason");

requireText(rust, "bounded_reader_rejects_growth_past_limit", "bounded reader unit test");
requireText(rust, "no_clobber_copy_preserves_existing_destination", "copy fault test");
requireText(rust, "no_clobber_move_preserves_existing_destination", "move fault test");
requireText(rust, "case_only_rename_uses_a_temporary_sibling", "case-only rename test");

// SEC-RS-003: workspace-root allowlist on FS invoke commands.
requireText(rust, "struct WorkspaceAllowlist", "workspace allowlist state");
requireText(rust, "ensure_within_allowed_roots", "workspace allowlist enforce");
requireText(rust, "authorize_workspace_path", "workspace allowlist authorize");
requireText(rust, "WORKSPACE_ROOTS_FILE_NAME", "workspace allowlist persistence");
requireText(rust, "allowlist_denies_paths_outside_authorized_roots", "workspace allowlist unit test");
// A folder picked in the dialog that cannot be authorized must be reported, not returned.
const folderDialog = functionSection(rust, "desktop_open_directory_dialog", "decode_hex_nibble");
requireText(folderDialog, "Result<Option<String>, String>", "folder dialog reports authorization errors");
assert.doesNotMatch(folderDialog, /let _ = allowlist\.authorize_workspace_path/, "folder dialog must not discard authorization errors");
requireText(rust, "allowlist_accepts_a_junction_folder_chosen_in_the_dialog", "junction folder unit test");
requireText(rust, "allowlist_keeps_remembered_folders_that_are_missing_at_startup", "unresolved root unit test");
requireText(readSection, "ensure_within_allowed_roots", "read gated by allowlist");
requireText(renameSection, "ensure_within_allowed_roots", "rename gated by allowlist");
requireText(moveSection, "ensure_within_allowed_roots", "move gated by allowlist");
const stampSection = functionSection(rust, "read_file_stamp_in_allowlist", "desktop_list_shallow_entries");
requireText(stampSection, "reject_nul_in_path", "file stamp rejects NUL paths");
requireText(stampSection, "ensure_within_allowed_roots", "file stamp gated by allowlist");
requireText(stampSection, "reject_symlink_or_reparse", "file stamp rejects symlinks and reparse points");
requireText(stampSection, "fn desktop_file_stamp", "file stamp command defined");
requireText(rust, "desktop_file_stamp,", "file stamp command registered");
requireText(rust, "file_stamp_checks_allowlist_links_and_missing_files", "file stamp unit test");
const fileDirectory = functionSection(rust, "desktop_get_file_directory", "inspect_drag_drop_path");
requireText(fileDirectory, "if !path.is_file()", "parent listing requires a file");
const parentCheck = fileDirectory.indexOf("allowlist.ensure_within_allowed_roots(parent)?");
assert.ok(parentCheck >= 0 && parentCheck < fileDirectory.indexOf("collect_markdown_files(parent)"),
  "validate the directory being listed before collecting entries");

// SEC-RS-003 (migration): allowlist rejections must stay machine-readable, and the startup
// restore must not discard the remembered folder when the rejection is only "not authorized
// yet". Without this, the first launch after shipping the allowlist wipes every existing
// user's remembered folder.
requireText(rust, "NOT_AUTHORIZED: No authorized workspace folder is open.", "allowlist empty error code");
requireText(rust, "NOT_AUTHORIZED: Path is outside the authorized workspace folders.", "allowlist outside error code");
requireText(html, "function isWorkspaceNotAuthorizedError", "frontend allowlist error probe");
requireText(html, "/NOT_AUTHORIZED:/", "frontend allowlist error code match");
const restoreStart = html.indexOf("async function restoreLastDirectory()");
assert.notEqual(restoreStart, -1, "restoreLastDirectory not found");
const restoreEnd = html.indexOf("function isChromeBlockedFolderError", restoreStart);
assert.notEqual(restoreEnd, -1, "restoreLastDirectory end marker not found");
const tauriRestore = html.slice(restoreStart, restoreEnd);
const guardAt = tauriRestore.indexOf("isWorkspaceNotAuthorizedError(err)");
const clearAt = tauriRestore.indexOf("storeLastDirectoryHandle(null)");
assert.notEqual(guardAt, -1, "restore missing NOT_AUTHORIZED guard");
assert.notEqual(clearAt, -1, "restore missing stale-path cleanup");
assert.ok(
  guardAt < clearAt,
  "restore must check NOT_AUTHORIZED before clearing the remembered folder"
);

console.log("OK Tauri filesystem contracts");
