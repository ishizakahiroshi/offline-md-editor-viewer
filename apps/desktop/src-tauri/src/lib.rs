use serde::Serialize;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};

#[derive(Serialize)]
struct DesktopFileEntry {
    kind: String,
    name: String,
    path: String,
    parent_path: String,
    modified: u128,
}

#[derive(Serialize)]
struct DesktopDirectoryListing {
    entries: Vec<DesktopFileEntry>,
    truncated: bool,
    warnings: Vec<String>,
}

#[derive(Default)]
struct DirectoryListingState {
    entries: Vec<DesktopFileEntry>,
    truncated: bool,
    warnings: Vec<String>,
}

#[derive(Default)]
struct CloseGuardState {
    frontend_ready: AtomicBool,
}

// LAUNCH-RS-001: 2 本目の exe 起動（別インスタンス）から届いたパスを、フロントエンドが
// 準備完了になるまで一時的に溜めておくキュー。emit イベントの取りこぼしと、初回起動自身の
// 引数（desktop_get_launch_file_path 側で処理済み）との二重処理を避けるための経路。
#[derive(Default)]
struct PendingLaunchPathsState {
    paths: Mutex<Vec<String>>,
}

const RAW_PATH_HEADER: &str = "x-offline-md-editor-path";

fn path_to_string(path: &Path) -> String {
    // 全コマンドで一貫した '/' 区切り表現を返す（HTML 側のキー比較を破綻させないため）。
    // Windows のバックスラッシュは '/' に正規化する。MAINT-002。
    path.to_string_lossy().replace('\\', "/")
}

fn reject_nul_in_path(path: &str) -> Result<(), String> {
    if path.contains('\0') {
        Err("Invalid path.".to_string())
    } else {
        Ok(())
    }
}

// SEC-RS-002: BUG-RS-004 / SEC-RS-001 はディレクトリ列挙中に見つかった symlink を除外するだけで、
// フロントエンドが単一の操作対象として直接渡すパス（読み書き・削除・改名・移動元・コピー元）自体が
// symlink やジャンクションだった場合までは検査していなかった。列挙済みリストは既に除外済みだが、
// 列挙してから操作するまでの間に対象が symlink へ差し替えられる TOCTOU も塞ぐため、破壊的操作の
// 直接対象はここで検査する。ユーザーが明示的に選ぶフォルダそのもの（ダイアログで開いた
// ルートフォルダ・親ディレクトリ）はここでは対象にしない。ジャンクション経由でプロジェクトフォルダを
// 運用する既存の使い方を壊さないため。
fn reject_symlink_or_reparse(path: &str) -> Result<(), String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err.to_string()),
    };
    if metadata.file_type().is_symlink() {
        return Err("Symbolic links are not supported.".to_string());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("Reparse points are not supported.".to_string());
        }
    }
    Ok(())
}

// SEC-RS-003: Backend allowlist of workspace roots. App-owned invoke FS commands may only
// read/write/list/delete/rename/move/copy/open-Explorer under roots the user authorized via
// an OS file/folder/save dialog, a launch argv path, or a drag-drop the Rust shell accepted.
// Roots are persisted under the WebView2 userdata directory so "reopen last folder" keeps
// working across restarts without letting the frontend expand the set (XSS cannot authorize
// a new root). Junction *roots* chosen through a dialog are stored after canonicalize
// (resolved target); direct symlink/reparse *operation targets* remain rejected by
// reject_symlink_or_reparse (SEC-RS-002).
// Allowlist rejections carry the machine-readable `NOT_AUTHORIZED:` prefix (same convention as
// `ALREADY_EXISTS:`). The frontend keys off it to tell "this folder was never authorized in this
// install" apart from a genuinely stale path, so that startup restore does not discard the
// remembered folder on the first launch after this security change.
const MAX_WORKSPACE_ROOTS: usize = 64;
const WORKSPACE_ROOTS_FILE_NAME: &str = "workspace-roots.v1.txt";

struct WorkspaceAllowlist {
    roots: Mutex<Vec<PathBuf>>,
    // Remembered lines that could not be resolved at startup (an unplugged drive, a share
    // that is offline). They never authorize anything, but they are written back so that the
    // folder works again once the drive returns. Treated as older than every resolved root.
    // Lock order: `roots` first, then `unresolved`.
    unresolved: Mutex<Vec<String>>,
    persist_path: Option<PathBuf>,
}

impl Default for WorkspaceAllowlist {
    fn default() -> Self {
        Self {
            roots: Mutex::new(Vec::new()),
            unresolved: Mutex::new(Vec::new()),
            persist_path: None,
        }
    }
}

impl WorkspaceAllowlist {
    fn load() -> Self {
        Self::load_from(
            std::env::var_os("WEBVIEW2_USER_DATA_FOLDER")
                .map(|folder| PathBuf::from(folder).join(WORKSPACE_ROOTS_FILE_NAME)),
        )
    }

    fn load_from(persist_path: Option<PathBuf>) -> Self {
        let mut roots = Vec::new();
        let mut unresolved: Vec<String> = Vec::new();
        if let Some(ref path) = persist_path {
            if let Ok(contents) = fs::read_to_string(path) {
                for line in contents.lines() {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let candidate = PathBuf::from(trimmed);
                    if let Ok(canonical) = fs::canonicalize(&candidate) {
                        if !roots.iter().any(|existing| existing == &canonical) {
                            roots.push(canonical);
                        }
                    } else if !unresolved.iter().any(|existing| existing == trimmed) {
                        unresolved.push(trimmed.to_string());
                    }
                    if roots.len() + unresolved.len() >= MAX_WORKSPACE_ROOTS {
                        break;
                    }
                }
            }
        }
        Self {
            roots: Mutex::new(roots),
            unresolved: Mutex::new(unresolved),
            persist_path,
        }
    }

    fn persist_locked(&self, roots: &[PathBuf], unresolved: &[String]) {
        let Some(ref path) = self.persist_path else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let body = unresolved
            .iter()
            .cloned()
            .chain(roots.iter().map(|root| path_to_string(root)))
            .collect::<Vec<_>>()
            .join("\n");
        let tmp = path.with_extension("txt.tmp");
        if fs::write(&tmp, body.as_bytes()).is_ok() && fs::rename(&tmp, path).is_err() {
            let _ = fs::remove_file(&tmp);
        }
    }

    fn authorize_canonical_root(&self, canonical_root: PathBuf) {
        let mut roots = self
            .roots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut unresolved = self
            .unresolved
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // A remembered folder that resolves again is now tracked as a normal root.
        let canonical_text = path_to_string(&canonical_root);
        unresolved.retain(|line| line != &canonical_text);
        if let Some(index) = roots
            .iter()
            .position(|existing| existing == &canonical_root)
        {
            // Refresh recency so repeatedly used roots are not the first eviction victims.
            let existing = roots.remove(index);
            roots.push(existing);
        } else {
            if roots.len() + unresolved.len() >= MAX_WORKSPACE_ROOTS {
                if unresolved.is_empty() {
                    roots.remove(0);
                } else {
                    unresolved.remove(0);
                }
            }
            roots.push(canonical_root);
        }
        self.persist_locked(&roots, &unresolved);
    }

    fn authorize_workspace_path(&self, path: &Path) -> Result<(), String> {
        reject_nul_in_path(&path_to_string(path))?;
        // Follow links here: this decides which folder the user chose, not what to operate
        // on. A junction folder picked in the folder dialog authorizes its target (the root is
        // stored canonicalized). Launch argv and drag-and-drop reject links before calling
        // this, and file operations keep rejecting link targets via reject_symlink_or_reparse.
        let metadata = fs::metadata(path).map_err(|err| err.to_string())?;
        let root = if metadata.is_dir() {
            path.to_path_buf()
        } else if metadata.is_file() {
            path.parent()
                .filter(|parent| !parent.as_os_str().is_empty())
                .ok_or_else(|| "Path has no parent directory.".to_string())?
                .to_path_buf()
        } else {
            return Err("Path is not a regular file or directory.".to_string());
        };
        let canonical = fs::canonicalize(&root).map_err(|err| err.to_string())?;
        self.authorize_canonical_root(canonical);
        Ok(())
    }

    fn ensure_within_allowed_roots(&self, path: &Path) -> Result<PathBuf, String> {
        let canonical = resolve_path_for_allowlist(path)?;
        let roots = self
            .roots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if roots.is_empty() {
            return Err(
                "NOT_AUTHORIZED: No authorized workspace folder is open. Open a folder or file first."
                    .to_string(),
            );
        }
        if roots
            .iter()
            .any(|root| is_path_within_root(&canonical, root))
        {
            Ok(canonical)
        } else {
            Err("NOT_AUTHORIZED: Path is outside the authorized workspace folders.".to_string())
        }
    }
}

fn is_path_within_root(path: &Path, root: &Path) -> bool {
    path == root || path.strip_prefix(root).is_ok()
}

/// Canonicalize `path` for allowlist comparison. If `path` does not exist yet (Save As /
/// create), walk up to an existing ancestor, canonicalize that, and rejoin the missing
/// trailing components so a not-yet-created child under an authorized root still passes.
fn resolve_path_for_allowlist(path: &Path) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() {
        return Err("Invalid path.".to_string());
    }
    if path.exists() {
        return fs::canonicalize(path).map_err(|err| err.to_string());
    }
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    let mut current = path.to_path_buf();
    loop {
        if current.exists() {
            let mut canonical = fs::canonicalize(&current).map_err(|err| err.to_string())?;
            for component in missing.iter().rev() {
                canonical.push(component);
            }
            return Ok(canonical);
        }
        let name = current.file_name().ok_or_else(|| {
            "NOT_AUTHORIZED: Path is outside the authorized workspace folders.".to_string()
        })?;
        missing.push(name.to_os_string());
        let parent = current
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .ok_or_else(|| {
                "NOT_AUTHORIZED: Path is outside the authorized workspace folders.".to_string()
            })?;
        current = parent.to_path_buf();
    }
}

const VIEWABLE_EXTENSIONS: &[&str] = &[
    "md", "markdown", "txt", "log", "rst", "adoc", "json", "yml", "yaml", "toml", "ini", "conf",
    "xml", "csv", "tsv", "sql", "diff", "patch",
];

const VIEWABLE_DOTFILES: &[&str] = &[
    ".gitignore",
    ".gitattributes",
    ".editorconfig",
    ".dockerignore",
    ".npmrc",
    ".prettierrc",
    ".eslintrc",
];

fn is_markdown_file(path: &Path) -> bool {
    let name_lower = path
        .file_name()
        .and_then(|name| name.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if VIEWABLE_DOTFILES.contains(&name_lower.as_str()) {
        return true;
    }
    if name_lower == ".env" || name_lower.starts_with(".env.") {
        return true;
    }
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| {
            let lower = ext.to_ascii_lowercase();
            VIEWABLE_EXTENSIONS.contains(&lower.as_str())
        })
        .unwrap_or(false)
}

fn modified_millis(path: &Path) -> u128 {
    fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

const MAX_LIST_DEPTH: usize = 32;
const MAX_LIST_ENTRIES: usize = 50_000;
const MAX_LIST_WARNINGS: usize = 8;

fn record_listing_warning(
    state: &mut DirectoryListingState,
    path: &Path,
    detail: impl Into<String>,
) {
    state.truncated = true;
    if state.warnings.len() < MAX_LIST_WARNINGS {
        state
            .warnings
            .push(format!("{}: {}", path_to_string(path), detail.into()));
    }
}

fn collect_markdown_files(dir: &Path) -> Result<DesktopDirectoryListing, String> {
    let mut state = DirectoryListingState::default();
    collect_markdown_files_inner(dir, &mut state, 0)?;
    Ok(DesktopDirectoryListing {
        entries: state.entries,
        truncated: state.truncated,
        warnings: state.warnings,
    })
}

fn collect_markdown_files_inner(
    dir: &Path,
    state: &mut DirectoryListingState,
    depth: usize,
) -> Result<(), String> {
    if depth > MAX_LIST_DEPTH {
        record_listing_warning(state, dir, "Directory tree is too deep to list.");
        return Ok(());
    }
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if depth == 0 => return Err(err.to_string()),
        Err(err) => {
            record_listing_warning(state, dir, err.to_string());
            return Ok(());
        }
    };
    for entry in entries {
        if state.entries.len() >= MAX_LIST_ENTRIES {
            record_listing_warning(
                state,
                dir,
                "Too many entries to list. Please open a smaller folder.",
            );
            break;
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(err) => {
                record_listing_warning(state, dir, err.to_string());
                continue;
            }
        };
        let path = entry.path();
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(err) => {
                record_listing_warning(state, &path, err.to_string());
                continue;
            }
        };
        if metadata.file_type().is_symlink() {
            continue;
        }
        // Windows のジャンクション/マウントポイント（REPARSE_POINT）も除外し、再帰ループや
        // 想定外ボリュームへの侵入を防ぐ。BUG-RS-004。
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
            if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
        }
        if metadata.is_dir() {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default()
                .to_string();
            let parent_path = path.parent().map(path_to_string).unwrap_or_default();
            state.entries.push(DesktopFileEntry {
                kind: "dir".to_string(),
                name,
                path: path_to_string(&path),
                parent_path,
                modified: modified_millis(&path),
            });
            collect_markdown_files_inner(&path, state, depth + 1)?;
        } else if metadata.is_file() {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default()
                .to_string();
            let parent_path = path.parent().map(path_to_string).unwrap_or_default();
            state.entries.push(DesktopFileEntry {
                kind: "file".to_string(),
                name,
                path: path_to_string(&path),
                parent_path,
                modified: modified_millis(&path),
            });
        }
    }
    Ok(())
}

#[tauri::command]
fn desktop_open_file_dialog(allowlist: tauri::State<'_, WorkspaceAllowlist>) -> Option<String> {
    let path = rfd::FileDialog::new()
        .add_filter("Markdown", &["md", "markdown"])
        .add_filter(
            "Plain text",
            &[
                "txt", "log", "rst", "adoc", "json", "yml", "yaml", "toml", "ini", "conf", "xml",
                "csv", "tsv", "sql", "diff", "patch",
            ],
        )
        .add_filter("All files", &["*"])
        .pick_file()?;
    // Authorize the parent folder so subsequent read/list/save under that folder work,
    // including "show parent tree" after opening a single file.
    let _ = allowlist.authorize_workspace_path(&path);
    Some(path_to_string(&path))
}

#[tauri::command]
fn desktop_save_file_dialog(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    suggested_name: Option<String>,
) -> Option<String> {
    let path = rfd::FileDialog::new()
        .add_filter("Markdown", &["md", "markdown"])
        .add_filter(
            "Plain text",
            &[
                "txt", "log", "rst", "adoc", "json", "yml", "yaml", "toml", "ini", "conf", "xml",
                "csv", "tsv", "sql", "diff", "patch",
            ],
        )
        .add_filter("All files", &["*"])
        .set_file_name(suggested_name.as_deref().unwrap_or("untitled.md"))
        .save_file()?;
    // Save As may target a folder the user has not opened as a workspace yet; the OS
    // dialog is the authorization event, so register the destination's parent.
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        let _ = allowlist.authorize_workspace_path(parent);
    }
    Some(path_to_string(&path))
}

#[tauri::command]
fn desktop_open_directory_dialog(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
) -> Result<Option<String>, String> {
    let Some(path) = rfd::FileDialog::new().pick_folder() else {
        return Ok(None);
    };
    // Report a failed authorization instead of returning a folder that every later
    // listing would reject with NOT_AUTHORIZED.
    allowlist
        .authorize_workspace_path(&path)
        .map_err(|err| format!("Could not open this folder: {}", err))?;
    Ok(Some(path_to_string(&path)))
}

// BUG-RS-106: 巨大ファイルの一括メモリ展開で OOM / 長時間応答停止を起こすのを防ぐ。
// HTML 側は数 MB の Markdown を想定しており、64 MiB を超えるテキストは編集対象外として明示拒否する。
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;

fn decode_hex_nibble(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

fn decode_path_header_value(encoded: &str) -> Result<String, String> {
    if encoded.is_empty() || encoded.len() % 2 != 0 {
        return Err("Invalid raw path header.".to_string());
    }
    let encoded_bytes = encoded.as_bytes();
    let mut bytes = Vec::with_capacity(encoded_bytes.len() / 2);
    for pair in encoded_bytes.chunks_exact(2) {
        let high =
            decode_hex_nibble(pair[0]).ok_or_else(|| "Invalid raw path header.".to_string())?;
        let low =
            decode_hex_nibble(pair[1]).ok_or_else(|| "Invalid raw path header.".to_string())?;
        bytes.push((high << 4) | low);
    }
    String::from_utf8(bytes).map_err(|_| "Raw path header is not valid UTF-8.".to_string())
}

fn path_from_raw_request(request: &tauri::ipc::Request<'_>) -> Result<String, String> {
    let mut values = request.headers().get_all(RAW_PATH_HEADER).iter();
    let value = values
        .next()
        .ok_or_else(|| "Missing raw path header.".to_string())?;
    if values.next().is_some() {
        return Err("Duplicate raw path header.".to_string());
    }
    let encoded = value
        .to_str()
        .map_err(|_| "Raw path header is not valid ASCII.".to_string())?;
    let path = decode_path_header_value(encoded)?;
    reject_nul_in_path(&path)?;
    Ok(path)
}

// BUG-TAURI-RAW-REQUEST-001: JSON で届いたバイト列（数値の配列）を Vec<u8> にする。
// 0..=255 の整数以外、配列以外は拒否する。raw body が使える経路ではこちらは通らない。
fn json_body_to_bytes(value: &serde_json::Value) -> Result<Vec<u8>, String> {
    let array = value
        .as_array()
        .ok_or_else(|| "Request body must be raw bytes or an array of bytes.".to_string())?;
    let mut bytes = Vec::with_capacity(array.len());
    for item in array {
        let number = item
            .as_u64()
            .ok_or_else(|| "Request body contains a non-byte value.".to_string())?;
        if number > u8::MAX as u64 {
            return Err("Request body contains a value outside 0..=255.".to_string());
        }
        bytes.push(number as u8);
    }
    Ok(bytes)
}

fn read_bounded<R: Read>(
    reader: R,
    initial_size: Option<u64>,
    max_bytes: u64,
) -> Result<Vec<u8>, String> {
    let capacity = initial_size
        .unwrap_or(0)
        .min(max_bytes)
        .try_into()
        .unwrap_or(0usize);
    let mut limited_reader = reader.take(max_bytes.saturating_add(1));
    let mut bytes = Vec::with_capacity(capacity);
    limited_reader
        .read_to_end(&mut bytes)
        .map_err(|err| err.to_string())?;
    if bytes.len() as u64 > max_bytes {
        return Err(format!(
            "File is too large to open in this editor (limit: {} MiB).",
            max_bytes / (1024 * 1024)
        ));
    }
    Ok(bytes)
}

#[tauri::command]
fn desktop_read_file_bytes(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    reject_nul_in_path(&path)?;
    let canonical = allowlist.ensure_within_allowed_roots(Path::new(&path))?;
    reject_symlink_or_reparse(&path)?;
    // BUG-RS-NEW-205: metadata と fs::read の間にファイルが成長すると、事前サイズ検査だけでは
    // 64 MiB 上限が fail-open になる。先にハンドルを開き、そのハンドルから上限 + 1 byte だけ読む。
    let file = fs::File::open(&canonical).map_err(|err| err.to_string())?;
    let initial_size = file.metadata().ok().map(|metadata| metadata.len());
    let bytes = read_bounded(file, initial_size, MAX_FILE_BYTES)?;
    Ok(tauri::ipc::Response::new(bytes))
}

// Inspect a relative file without reading it or granting access. Keep permission
// errors distinct from a missing file and reject indirect filesystem entries.
#[tauri::command]
fn desktop_workspace_file_exists(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    root: String,
    relative_path: String,
) -> Result<bool, String> {
    reject_nul_in_path(&root)?;
    reject_nul_in_path(&relative_path)?;
    let root = allowlist.ensure_within_allowed_roots(Path::new(&root))?;
    let mut target = root.clone();
    for part in relative_path.split('/') {
        if part.is_empty()
            || part.contains([':', '\\'])
            || !matches!(
                Path::new(part).components().collect::<Vec<_>>().as_slice(),
                [std::path::Component::Normal(_)]
            )
        {
            return Err("Invalid relative file reference.".into());
        }
        target.push(part);
        reject_symlink_or_reparse(&path_to_string(&target))?;
    }
    match fs::metadata(&target) {
        Ok(metadata) => {
            let canonical = allowlist.ensure_within_allowed_roots(&target)?;
            Ok(metadata.is_file() && is_path_within_root(&canonical, &root))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

fn publish_new_bytes(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut output = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)?;
    let result = output.write_all(bytes).and_then(|_| output.sync_all());
    drop(output);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

#[tauri::command]
fn desktop_save_target_exists(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    path: String,
) -> Result<bool, String> {
    let canonical = allowlist.ensure_within_allowed_roots(Path::new(&path))?;
    reject_symlink_or_reparse(&path)?;
    canonical.try_exists().map_err(|err| err.to_string())
}

#[tauri::command]
fn desktop_create_png(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let path = path_from_raw_request(&request)?;
    let canonical = allowlist.ensure_within_allowed_roots(Path::new(&path))?;
    reject_symlink_or_reparse(&path)?;
    if !canonical
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
    {
        return Err("Expected a PNG filename.".into());
    }
    let bytes: std::borrow::Cow<'_, [u8]> = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => std::borrow::Cow::Borrowed(raw.as_slice()),
        tauri::ipc::InvokeBody::Json(value) => std::borrow::Cow::Owned(json_body_to_bytes(value)?),
    };
    if bytes.len() as u64 > MAX_FILE_BYTES || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Expected a PNG within the file size limit.".into());
    }
    publish_new_bytes(&canonical, bytes.as_ref()).map_err(|err| err.to_string())
}

fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    atomic_write_checked(path, data, None)
}

const ATOMIC_WRITE_TEMP_PREFIX: &str = ".offline-md-editor-viewer-save-";

const FILE_CHANGED_ERROR: &str =
    "FILE_CHANGED: File changed on disk. Use Save As to keep both versions.";

// Save errors carry a machine-readable prefix, like `ALREADY_EXISTS:`. The frontend shows its own
// text for each code in the chosen language, so the text here stays in English.
fn describe_write_error(err: &io::Error) -> String {
    match err.raw_os_error() {
        // BUG-RS-010: Windows answers 5 (ERROR_ACCESS_DENIED) when another process holds the file
        // and also when the file is read-only, so the text names both.
        Some(5) | Some(32) | Some(33) => format!(
            "FILE_LOCKED: The file is in use by another app or write-protected. \
             The file on disk was not changed: {err}"
        ),
        // `ErrorKind::StorageFull` is newer than the supported Rust version.
        Some(39) | Some(112) => format!("DISK_FULL: There is not enough free space: {err}"),
        _ if err.kind() == io::ErrorKind::NotFound => {
            format!("FILE_NOT_FOUND: The file or its folder was not found: {err}")
        }
        _ => err.to_string(),
    }
}

fn atomic_write_checked(path: &Path, data: &[u8], expected: Option<&str>) -> Result<(), String> {
    if expected == Some("new") {
        return publish_new_bytes(path, data).map_err(|err| {
            if is_already_exists_error(&err) {
                FILE_CHANGED_ERROR.to_string()
            } else {
                describe_write_error(&err)
            }
        });
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "Target path has no parent directory.".to_string())?;
    path.file_name()
        .ok_or_else(|| "Target path has no file name.".to_string())?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    // Fixed-length name that does not depend on the target's name, so a target whose name
    // is already close to the 255-character limit can still be saved. Same folder, so the
    // final rename stays on one volume.
    let tmp_path = parent.join(format!("{}{}-{}.tmp", ATOMIC_WRITE_TEMP_PREFIX, pid, nanos));

    let result = (|| -> Result<(), String> {
        let mut file = fs::File::create(&tmp_path).map_err(|err| describe_write_error(&err))?;
        file.write_all(data)
            .map_err(|err| describe_write_error(&err))?;
        file.flush().map_err(|err| describe_write_error(&err))?;
        file.sync_all().map_err(|err| describe_write_error(&err))?;
        drop(file);
        if let Some(version) = expected {
            use sha2::{Digest, Sha256};
            let original = fs::File::open(path).map_err(|err| describe_write_error(&err))?;
            let mut digest = Sha256::new();
            let mut limited = std::io::Read::take(original, MAX_FILE_BYTES + 1);
            let len = std::io::copy(&mut limited, &mut digest)
                .map_err(|err| describe_write_error(&err))?;
            if len > MAX_FILE_BYTES || format!("{:x}", digest.finalize()) != version {
                return Err(FILE_CHANGED_ERROR.to_string());
            }
        }
        fs::rename(&tmp_path, path).map_err(|err| describe_write_error(&err))?;
        Ok(())
    })();

    if result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    result
}

#[tauri::command]
fn desktop_write_file_text(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    path: String,
    text: String,
) -> Result<(), String> {
    reject_nul_in_path(&path)?;
    let canonical = allowlist.ensure_within_allowed_roots(Path::new(&path))?;
    reject_symlink_or_reparse(&path)?;
    // BUG-RS-106: 巨大ペイロードの書き込みは fs::File::create → write_all 経由でメモリ・I/O を圧迫する。
    if text.len() as u64 > MAX_FILE_BYTES {
        return Err(format!(
            "Content is too large to save (limit: {} MiB).",
            MAX_FILE_BYTES / (1024 * 1024)
        ));
    }
    atomic_write(&canonical, text.as_bytes())
}

#[tauri::command]
fn desktop_write_file_bytes(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let path = path_from_raw_request(&request)?;
    let canonical = allowlist.ensure_within_allowed_roots(Path::new(&path))?;
    reject_symlink_or_reparse(&path)?;
    // BUG-TAURI-RAW-REQUEST-001: フロントは Uint8Array をそのまま invoke へ渡すが、この
    // IPC 経路では raw body にならず JSON の数値配列として届く
    // （実機で保存が全て失敗することを確認済み）。raw body だけを受ける実装だと
    // Desktop 版で保存が一切できない。応答側の BUG-TAURI-RAW-RESPONSE-001 と同じ根本原因なので、
    // 送信側も両方の形を受ける。JSON 経路でも 0..=255 の整数配列以外は拒否し、
    // 上限検査は共通で通す。
    let bytes: std::borrow::Cow<'_, [u8]> = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => std::borrow::Cow::Borrowed(raw.as_slice()),
        tauri::ipc::InvokeBody::Json(value) => std::borrow::Cow::Owned(json_body_to_bytes(value)?),
    };
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(format!(
            "Content is too large to save (limit: {} MiB).",
            MAX_FILE_BYTES / (1024 * 1024)
        ));
    }
    let expected = request
        .headers()
        .get("x-expected-version")
        .map(|value| value.to_str().map_err(|err| err.to_string()))
        .transpose()?;
    atomic_write_checked(&canonical, bytes.as_ref(), expected)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopFileStamp {
    exists: bool,
    modified: u64,
    size: u64,
}

fn read_file_stamp_in_allowlist(
    allowlist: &WorkspaceAllowlist,
    path: &str,
) -> Result<DesktopFileStamp, String> {
    reject_nul_in_path(path)?;
    let canonical = allowlist.ensure_within_allowed_roots(Path::new(path))?;
    reject_symlink_or_reparse(path)?;
    match fs::metadata(&canonical) {
        Ok(metadata) => {
            if !metadata.is_file() {
                return Ok(DesktopFileStamp {
                    exists: false,
                    modified: 0,
                    size: 0,
                });
            }
            let modified = metadata
                .modified()
                .ok()
                .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
                .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
                .unwrap_or(0);
            Ok(DesktopFileStamp {
                exists: true,
                modified,
                size: metadata.len(),
            })
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(DesktopFileStamp {
            exists: false,
            modified: 0,
            size: 0,
        }),
        Err(err) => Err(err.to_string()),
    }
}

#[tauri::command]
fn desktop_file_stamp(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    path: String,
) -> Result<DesktopFileStamp, String> {
    read_file_stamp_in_allowlist(&allowlist, &path)
}

#[tauri::command]
fn desktop_list_shallow_entries(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    dir_path: String,
) -> Result<DesktopDirectoryListing, String> {
    reject_nul_in_path(&dir_path)?;
    allowlist.ensure_within_allowed_roots(Path::new(&dir_path))?;
    let dir = PathBuf::from(&dir_path);
    let read_dir = fs::read_dir(&dir).map_err(|e| e.to_string())?;
    let mut state = DirectoryListingState::default();
    for entry in read_dir {
        // BUG-RS-105: collect_markdown_files_inner と同様に上限を設け、
        // 1 ディレクトリに数百万エントリある pathological ケースで UI 無応答を防ぐ。
        if state.entries.len() >= MAX_LIST_ENTRIES {
            record_listing_warning(
                &mut state,
                &dir,
                "Too many entries to list. Please open a smaller folder.",
            );
            break;
        }
        // FBL-002 (2026-07-03): エントリ単位の取得失敗（列挙中の削除競合・ACL 拒否等）で
        // 列挙全体を Err にせず skip する。deep 列挙 collect_markdown_files_inner と同方針。
        let entry = match entry {
            Ok(entry) => entry,
            Err(err) => {
                record_listing_warning(&mut state, &dir, err.to_string());
                continue;
            }
        };
        let entry_path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let metadata = match fs::symlink_metadata(&entry_path) {
            Ok(metadata) => metadata,
            Err(err) => {
                record_listing_warning(&mut state, &entry_path, err.to_string());
                continue;
            }
        };
        if metadata.file_type().is_symlink() {
            continue;
        }
        // BUG-RS-NEW-204: collect_markdown_files_inner と同じく、Windows のジャンクション
        // /マウントポイント (REPARSE_POINT) を浅い列挙でも除外して、深い列挙との整合を取る。
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
            if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
        }
        if metadata.is_dir() {
            state.entries.push(DesktopFileEntry {
                kind: "dir".to_string(),
                name,
                path: path_to_string(&entry_path),
                parent_path: path_to_string(&dir),
                modified: modified_millis(&entry_path),
            });
        } else if metadata.is_file() {
            state.entries.push(DesktopFileEntry {
                kind: "file".to_string(),
                name,
                path: path_to_string(&entry_path),
                parent_path: path_to_string(&dir),
                modified: modified_millis(&entry_path),
            });
        }
    }
    Ok(DesktopDirectoryListing {
        entries: state.entries,
        truncated: state.truncated,
        warnings: state.warnings,
    })
}

fn is_already_exists_error(err: &io::Error) -> bool {
    err.kind() == io::ErrorKind::AlreadyExists || matches!(err.raw_os_error(), Some(80) | Some(183))
}

fn already_exists_error(kind: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::AlreadyExists,
        format!("An item with that name already exists: {}", kind),
    )
}

fn unique_temp_sibling(parent: &Path) -> io::Result<PathBuf> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    for counter in 0..1000u32 {
        let candidate = parent.join(format!(
            ".offline-md-editor-viewer-temp-{}-{}-{}",
            pid, nanos, counter
        ));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "Could not allocate a temporary sibling path.",
    ))
}

#[cfg(windows)]
fn move_without_replace(source: &Path, destination: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(
            existing_file_name: *const u16,
            new_file_name: *const u16,
            flags: u32,
        ) -> i32;
    }

    const MOVEFILE_WRITE_THROUGH: u32 = 0x00000008;
    let source_wide: Vec<u16> = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let destination_wide: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let result = unsafe {
        MoveFileExW(
            source_wide.as_ptr(),
            destination_wide.as_ptr(),
            MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn move_without_replace(source: &Path, destination: &Path) -> io::Result<()> {
    if destination.exists() {
        return Err(already_exists_error(destination.to_string_lossy().as_ref()));
    }
    fs::rename(source, destination)
}

#[cfg(windows)]
fn windows_file_identity(path: &Path) -> io::Result<(u32, u64)> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    #[allow(dead_code)]
    #[repr(C)]
    struct ByHandleFileInformation {
        file_attributes: u32,
        creation_time_low: u32,
        creation_time_high: u32,
        last_access_time_low: u32,
        last_access_time_high: u32,
        last_write_time_low: u32,
        last_write_time_high: u32,
        volume_serial_number: u32,
        file_size_high: u32,
        file_size_low: u32,
        number_of_links: u32,
        file_index_high: u32,
        file_index_low: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateFileW(
            file_name: *const u16,
            desired_access: u32,
            share_mode: u32,
            security_attributes: *mut c_void,
            creation_disposition: u32,
            flags_and_attributes: u32,
            template_file: isize,
        ) -> isize;
        fn GetFileInformationByHandle(
            file: isize,
            information: *mut ByHandleFileInformation,
        ) -> i32;
        fn CloseHandle(object: isize) -> i32;
    }

    const INVALID_HANDLE_VALUE: isize = -1;
    const FILE_SHARE_READ: u32 = 0x00000001;
    const FILE_SHARE_WRITE: u32 = 0x00000002;
    const FILE_SHARE_DELETE: u32 = 0x00000004;
    const OPEN_EXISTING: u32 = 3;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x02000000;
    let path_wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let handle = unsafe {
        CreateFileW(
            path_wide.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null_mut(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            0,
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let mut information: ByHandleFileInformation = unsafe { std::mem::zeroed() };
    let result = unsafe { GetFileInformationByHandle(handle, &mut information) };
    let close_result = unsafe { CloseHandle(handle) };
    if result == 0 {
        return Err(io::Error::last_os_error());
    }
    if close_result == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((
        information.volume_serial_number,
        (u64::from(information.file_index_high) << 32) | u64::from(information.file_index_low),
    ))
}

#[cfg(windows)]
fn same_file_identity(source: &Path, destination: &Path) -> io::Result<bool> {
    Ok(windows_file_identity(source)? == windows_file_identity(destination)?)
}

#[cfg(not(windows))]
fn same_file_identity(source: &Path, destination: &Path) -> io::Result<bool> {
    Ok(fs::canonicalize(source)? == fs::canonicalize(destination)?)
}

fn case_only_rename(source: &Path, destination: &Path) -> io::Result<()> {
    let parent = source
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Source has no parent."))?;
    let temporary = unique_temp_sibling(parent)?;
    move_without_replace(source, &temporary)?;
    match move_without_replace(&temporary, destination) {
        Ok(()) => Ok(()),
        Err(err) => {
            if let Err(restore_err) = move_without_replace(&temporary, source) {
                return Err(io::Error::other(format!(
                    "Rename failed and the temporary path could not be restored ({}): {}",
                    restore_err, err
                )));
            }
            Err(err)
        }
    }
}

fn rename_without_replace(source: &Path, destination: &Path) -> io::Result<()> {
    if source == destination {
        return Ok(());
    }
    if destination.exists() {
        // Windows treats paths differing only by case as the same directory entry. Move through
        // an owned sibling temporary name so a case-only rename does not trip the no-clobber rule.
        if same_file_identity(source, destination).unwrap_or(false) {
            return case_only_rename(source, destination);
        }
        return Err(already_exists_error(destination.to_string_lossy().as_ref()));
    }
    move_without_replace(source, destination)
}

#[tauri::command]
fn desktop_rename_file(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    path: String,
    new_name: String,
) -> Result<String, String> {
    reject_nul_in_path(&path)?;
    allowlist.ensure_within_allowed_roots(Path::new(&path))?;
    reject_symlink_or_reparse(&path)?;
    if !is_valid_child_name(&new_name) {
        return Err("Invalid file name.".to_string());
    }
    let old_path = PathBuf::from(path);
    let parent = old_path
        .parent()
        .ok_or_else(|| "File has no parent directory".to_string())?;
    let new_path = parent.join(new_name.trim());
    rename_without_replace(&old_path, &new_path).map_err(|err| {
        if is_already_exists_error(&err) {
            "ALREADY_EXISTS: A file with that name already exists.".to_string()
        } else {
            err.to_string()
        }
    })?;
    Ok(path_to_string(&new_path))
}

fn is_cross_device_error(err: &io::Error) -> bool {
    // Windows: ERROR_NOT_SAME_DEVICE = 17. Linux/macOS: EXDEV = 18.
    matches!(err.raw_os_error(), Some(17) | Some(18))
}

fn remove_owned_path(path: &Path, is_dir: bool) {
    if is_dir {
        let _ = fs::remove_dir_all(path);
    } else {
        let _ = fs::remove_file(path);
    }
}

fn move_across_devices(
    source: &Path,
    destination: &Path,
    source_is_dir: bool,
) -> Result<(), String> {
    move_across_devices_with(source, destination, source_is_dir, move_without_replace)
}

fn move_across_devices_with(
    source: &Path,
    destination: &Path,
    source_is_dir: bool,
    publish: impl FnOnce(&Path, &Path) -> io::Result<()>,
) -> Result<(), String> {
    let parent = destination
        .parent()
        .ok_or_else(|| "Target path has no parent directory.".to_string())?;
    let temporary = unique_temp_sibling(parent).map_err(|err| err.to_string())?;
    move_stamp(source, source_is_dir).map_err(|err| err.to_string())?;
    let copied = if source_is_dir {
        copy_dir_recursive(source, &temporary, DirectoryCopyMode::Move)?
    } else {
        copy_file_no_replace(source, &temporary)?;
        CopiedEntry::File
    };

    if let Err(err) = publish(&temporary, destination) {
        remove_owned_path(&temporary, source_is_dir);
        if is_already_exists_error(&err) {
            return Err("ALREADY_EXISTS: An item with that name already exists.".to_string());
        }
        return Err(format!("Could not finalize the moved item: {}", err));
    }

    // Preflight the whole tree before deleting anything. Recheck each entry at removal.
    let remove_result = check_move_copy(source, destination, &copied, false)
        .and_then(|_| check_move_copy(source, destination, &copied, true));
    if let Err(err) = remove_result {
        return Err(format!(
            "Move stopped after copying to {}: {}. Check both locations.",
            path_to_string(destination),
            err
        ));
    }
    Ok(())
}

#[tauri::command]
fn desktop_move_entry(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    source_path: String,
    target_dir_path: String,
) -> Result<String, String> {
    reject_nul_in_path(&source_path)?;
    reject_nul_in_path(&target_dir_path)?;
    allowlist.ensure_within_allowed_roots(Path::new(&source_path))?;
    allowlist.ensure_within_allowed_roots(Path::new(&target_dir_path))?;
    reject_symlink_or_reparse(&source_path)?;
    let source = PathBuf::from(source_path);
    let target_dir = PathBuf::from(target_dir_path);
    if !source.exists() {
        return Err("Source does not exist.".to_string());
    }
    if !target_dir.is_dir() {
        return Err("Target directory does not exist.".to_string());
    }
    let source_name = source
        .file_name()
        .ok_or_else(|| "Source has no file name.".to_string())?;
    let source_parent = source
        .parent()
        .ok_or_else(|| "Source has no parent directory.".to_string())?;
    let canonical_source = fs::canonicalize(&source).map_err(|err| err.to_string())?;
    let canonical_target_dir = fs::canonicalize(&target_dir).map_err(|err| err.to_string())?;
    let canonical_parent = fs::canonicalize(source_parent).map_err(|err| err.to_string())?;
    if canonical_parent == canonical_target_dir {
        return Ok(path_to_string(&source));
    }
    if canonical_source.is_dir() && canonical_target_dir.starts_with(&canonical_source) {
        return Err(
            "MOVE_INVALID: Cannot move a directory into itself or one of its subdirectories."
                .to_string(),
        );
    }
    let target = target_dir.join(source_name);
    if target.exists() {
        return Err("ALREADY_EXISTS: An item with that name already exists.".to_string());
    }
    let source_is_dir = source.is_dir();
    if let Err(err) = move_without_replace(&source, &target) {
        if is_cross_device_error(&err) {
            move_across_devices(&source, &target, source_is_dir)?;
        } else if is_already_exists_error(&err) {
            return Err("ALREADY_EXISTS: An item with that name already exists.".to_string());
        } else {
            return Err(err.to_string());
        }
    }
    Ok(path_to_string(&target))
}

#[tauri::command]
fn desktop_delete_file(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    path: String,
) -> Result<(), String> {
    reject_nul_in_path(&path)?;
    let canonical = allowlist.ensure_within_allowed_roots(Path::new(&path))?;
    reject_symlink_or_reparse(&path)?;
    fs::remove_file(&canonical).map_err(|err| err.to_string())
}

fn is_valid_child_name(name: &str) -> bool {
    let trimmed = name.trim();
    let base_name = trimmed
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let is_windows_reserved = matches!(
        base_name.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    !trimmed.is_empty()
        && trimmed != "."
        && trimmed != ".."
        && !trimmed.ends_with('.')
        && !trimmed.ends_with(' ')
        && !is_windows_reserved
        && !trimmed.chars().any(|ch| {
            ch.is_control() || matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
}

#[tauri::command]
fn desktop_create_directory(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    parent_path: String,
    name: String,
) -> Result<String, String> {
    reject_nul_in_path(&parent_path)?;
    allowlist.ensure_within_allowed_roots(Path::new(&parent_path))?;
    if !is_valid_child_name(&name) {
        return Err("Invalid folder name.".to_string());
    }
    let parent = PathBuf::from(parent_path);
    if !parent.is_dir() {
        return Err("Parent directory does not exist.".to_string());
    }
    let new_path = parent.join(name.trim());
    if new_path.exists() {
        return Err("ALREADY_EXISTS: A folder with that name already exists.".to_string());
    }
    fs::create_dir(&new_path).map_err(|err| err.to_string())?;
    Ok(path_to_string(&new_path))
}

#[tauri::command]
fn desktop_create_file(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    parent_path: String,
    name: String,
) -> Result<String, String> {
    reject_nul_in_path(&parent_path)?;
    allowlist.ensure_within_allowed_roots(Path::new(&parent_path))?;
    if !is_valid_child_name(&name) {
        return Err("Invalid file name.".to_string());
    }
    let parent = PathBuf::from(parent_path);
    if !parent.is_dir() {
        return Err("Parent directory does not exist.".to_string());
    }
    let new_path = parent.join(name.trim());
    // BUG-RS-NEW-201: 事前 `exists()` チェックと `fs::write` の間に同名ファイルが作られると、
    // fs::write は既存ファイルを truncate して空にする（サイレントなデータ消失）。
    // create_new(true) で OS レベルの原子的な「無ければ作る／あれば失敗」に置き換える。
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&new_path)
    {
        Ok(_) => Ok(path_to_string(&new_path)),
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            Err("ALREADY_EXISTS: A file with that name already exists.".to_string())
        }
        Err(err) => Err(err.to_string()),
    }
}

/// Copy a single file or directory tree from `source_path` into `target_dir_path`.
/// If an entry with the same name already exists, a numeric suffix " (1)", " (2)", …
/// is appended to the stem (or bare name for folders) until a free slot is found.
/// Returns the final destination path.
#[tauri::command]
fn desktop_copy_entry(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    source_path: String,
    target_dir_path: String,
) -> Result<String, String> {
    reject_nul_in_path(&source_path)?;
    reject_nul_in_path(&target_dir_path)?;
    allowlist.ensure_within_allowed_roots(Path::new(&source_path))?;
    allowlist.ensure_within_allowed_roots(Path::new(&target_dir_path))?;
    reject_symlink_or_reparse(&source_path)?;
    let source = PathBuf::from(&source_path);
    let target_dir = PathBuf::from(&target_dir_path);
    if !source.exists() {
        return Err("Source does not exist.".to_string());
    }
    if !target_dir.is_dir() {
        return Err("Target directory does not exist.".to_string());
    }
    if source.is_dir() {
        let canonical_source = fs::canonicalize(&source).map_err(|err| err.to_string())?;
        let canonical_target_dir = fs::canonicalize(&target_dir).map_err(|err| err.to_string())?;
        if canonical_target_dir.starts_with(&canonical_source) {
            return Err(
                "COPY_INVALID: Cannot copy a directory into itself or one of its subdirectories."
                    .to_string(),
            );
        }
    }
    let name = source
        .file_name()
        .ok_or_else(|| "Source has no file name.".to_string())?
        .to_string_lossy()
        .into_owned();
    let dest_name = resolve_unique_name(&target_dir, &name);
    let dest = target_dir.join(&dest_name);
    if source.is_dir() {
        copy_dir_recursive(&source, &dest, DirectoryCopyMode::Copy)?;
    } else {
        copy_file_no_replace(&source, &dest)?;
    }
    Ok(path_to_string(&dest))
}

/// Returns a name that does not yet exist inside `dir`.  If `name` is already free,
/// returns it unchanged.  Otherwise appends " (1)", " (2)", … to the stem.
fn resolve_unique_name(dir: &Path, name: &str) -> String {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return name.to_string();
    }
    // Split into stem + extension (extension may be empty for folders or dotfiles)
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| name.to_string());
    let ext = path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let mut counter: u32 = 1;
    loop {
        let candidate_name = format!("{} ({}){}", stem, counter, ext);
        if !dir.join(&candidate_name).exists() {
            return candidate_name;
        }
        counter += 1;
    }
}

const MAX_COPY_DEPTH: usize = 64;

// Windows keeps the "downloaded from the internet" mark (Mark-of-the-Web) in the
// Zone.Identifier alternate data stream. copy_file_no_replace writes only the main stream,
// so the mark is carried over explicitly: a copy or a cross-drive move must not make a
// downloaded file look local. A destination volume that has no alternate data streams at
// all (for example FAT/exFAT, or a share without stream support) cannot store the mark;
// copies there are still made without it, as before the mark was carried over. Any other
// failure to write the mark removes the copy.
#[cfg_attr(not(windows), allow(dead_code))]
const ZONE_IDENTIFIER_STREAM: &str = ":Zone.Identifier";
#[cfg_attr(not(windows), allow(dead_code))]
const MAX_ZONE_IDENTIFIER_BYTES: u64 = 64 * 1024;

#[cfg_attr(not(windows), allow(dead_code))]
fn stream_path(path: &Path, stream: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(stream);
    PathBuf::from(name)
}

// Errors Windows returns for a stream name on a volume without alternate data streams.
#[cfg(windows)]
fn volume_lacks_streams(err: &io::Error) -> bool {
    const ERROR_NOT_SUPPORTED: i32 = 50;
    const ERROR_INVALID_PARAMETER: i32 = 87;
    const ERROR_INVALID_NAME: i32 = 123;
    matches!(
        err.raw_os_error(),
        Some(ERROR_NOT_SUPPORTED | ERROR_INVALID_PARAMETER | ERROR_INVALID_NAME)
    )
}

#[cfg(windows)]
fn read_zone_identifier(source: &Path) -> Result<Option<Vec<u8>>, String> {
    let stream = match fs::File::open(stream_path(source, ZONE_IDENTIFIER_STREAM)) {
        Ok(stream) => stream,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        // Volumes without alternate data streams cannot hold a mark in the first place.
        Err(err) if volume_lacks_streams(&err) => return Ok(None),
        Err(err) => {
            return Err(format!(
                "Could not read the download mark (Zone.Identifier) of the source: {}",
                err
            ))
        }
    };
    read_bounded(stream, None, MAX_ZONE_IDENTIFIER_BYTES)
        .map(Some)
        .map_err(|_| "The download mark (Zone.Identifier) of the source is too large.".to_string())
}

#[cfg(not(windows))]
fn read_zone_identifier(_source: &Path) -> Result<Option<Vec<u8>>, String> {
    Ok(None)
}

#[cfg(windows)]
fn write_zone_identifier(destination: &Path, mark: &[u8]) -> Result<(), String> {
    store_zone_identifier(
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(stream_path(destination, ZONE_IDENTIFIER_STREAM)),
        mark,
    )
}

#[cfg(windows)]
fn store_zone_identifier(stream: io::Result<fs::File>, mark: &[u8]) -> Result<(), String> {
    let failed = |err: io::Error| {
        format!(
            "Could not keep the download mark (Zone.Identifier) on the copy, so the copy was not made: {}",
            err
        )
    };
    let mut stream = match stream {
        Ok(stream) => stream,
        // The destination volume has no alternate data streams: copy without the mark.
        Err(err) if volume_lacks_streams(&err) => return Ok(()),
        Err(err) => return Err(failed(err)),
    };
    stream.write_all(mark).map_err(failed)?;
    stream.sync_all().map_err(failed)
}

#[cfg(not(windows))]
fn write_zone_identifier(_destination: &Path, _mark: &[u8]) -> Result<(), String> {
    Ok(())
}

fn copy_file_no_replace(source: &Path, destination: &Path) -> Result<(), String> {
    let mut source_file = fs::File::open(source).map_err(|err| err.to_string())?;
    let zone_identifier = read_zone_identifier(source)?;
    let mut destination_file = match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
    {
        Ok(file) => file,
        Err(err) => return Err(err.to_string()),
    };
    let result = (|| -> Result<(), String> {
        io::copy(&mut source_file, &mut destination_file).map_err(|err| err.to_string())?;
        destination_file.sync_all().map_err(|err| err.to_string())?;
        if let Some(mark) = zone_identifier.as_deref() {
            write_zone_identifier(destination, mark)?;
        }
        Ok(())
    })();
    drop(destination_file);
    if result.is_err() {
        let _ = fs::remove_file(destination);
    }
    result
}

#[derive(Clone, Copy)]
enum DirectoryCopyMode {
    Copy,
    Move,
}

enum CopiedEntry {
    File,
    Directory(Vec<(std::ffi::OsString, CopiedEntry)>),
}

fn indirect_entry(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x0400 != 0 {
            return true; // FILE_ATTRIBUTE_REPARSE_POINT
        }
    }
    meta.file_type().is_symlink()
}

fn move_stamp(path: &Path, directory: bool) -> io::Result<(u64, Option<SystemTime>)> {
    let meta = fs::symlink_metadata(path)?;
    let expected = if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    };
    if !expected || indirect_entry(&meta) {
        return Err(io::Error::other("Unexpected move entry type"));
    }
    Ok((meta.len(), meta.modified().ok()))
}

fn check_move_copy(
    source: &Path,
    destination: &Path,
    copied: &CopiedEntry,
    remove: bool,
) -> io::Result<()> {
    let conflict = || io::Error::other("Contents changed during move");
    let directory = matches!(copied, CopiedEntry::Directory(_));
    let original = move_stamp(source, directory)?;
    let copy = move_stamp(destination, directory)?;
    match copied {
        CopiedEntry::Directory(children) => {
            for path in [source, destination] {
                let count = fs::read_dir(path)?.try_fold(0, |n, entry| entry.map(|_| n + 1))?;
                if count != children.len() {
                    return Err(conflict());
                }
            }
            for (name, child) in children {
                check_move_copy(&source.join(name), &destination.join(name), child, remove)?;
            }
            if remove {
                move_stamp(destination, true)?;
                move_stamp(source, true)?;
                fs::remove_dir(source)?;
            }
        }
        CopiedEntry::File => {
            if original.0 != copy.0 {
                return Err(conflict());
            }
            let mut options = fs::OpenOptions::new();
            options.read(true);
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                options.share_mode(1 | 4); // Allow reads and deletion, deny writers during comparison.
            }
            let mut a = options.open(source)?;
            let mut b = options.open(destination)?;
            let mut left = vec![0; 65536];
            let mut right = vec![0; left.len()];
            loop {
                let n = a.read(&mut left)?;
                if n == 0 {
                    if b.read(&mut right)? != 0 {
                        return Err(conflict());
                    }
                    break;
                }
                b.read_exact(&mut right[..n])?;
                if left[..n] != right[..n] {
                    return Err(conflict());
                }
            }
            if remove {
                if move_stamp(destination, false)? != copy || move_stamp(source, false)? != original
                {
                    return Err(conflict());
                }
                fs::remove_file(source)?;
            }
        }
    }
    Ok(())
}

fn copy_dir_recursive(
    src: &Path,
    dest: &Path,
    mode: DirectoryCopyMode,
) -> Result<CopiedEntry, String> {
    // The root is claimed with create_dir, so cleanup on failure can only remove a directory
    // created by this operation. No existing destination is ever replaced.
    fs::create_dir(dest).map_err(|err| err.to_string())?;
    match copy_dir_recursive_inner(src, dest, 0, mode) {
        Ok(copied) => Ok(copied),
        Err(e) => {
            let _ = fs::remove_dir_all(dest);
            Err(e)
        }
    }
}

fn copy_dir_recursive_inner(
    src: &Path,
    dest: &Path,
    depth: usize,
    mode: DirectoryCopyMode,
) -> Result<CopiedEntry, String> {
    let mut children = Vec::new();
    if depth > MAX_COPY_DEPTH {
        return Err("Directory tree is too deep to copy.".to_string());
    }
    for entry in fs::read_dir(src).map_err(|err| err.to_string())? {
        let entry = entry.map_err(|err| err.to_string())?;
        let src_child = entry.path();
        // symlink を辿らず種別判定。symlink はコピー対象から除外（ループ・脱出防止）
        let meta = fs::symlink_metadata(&src_child).map_err(|err| err.to_string())?;
        if indirect_entry(&meta) {
            // A move will delete the source after copying. Never omit an entry in that case.
            if matches!(mode, DirectoryCopyMode::Move) {
                return Err(
                    "Cannot move a folder containing links or reparse points across drives."
                        .to_string(),
                );
            }
            continue;
        }
        let dest_child = dest.join(entry.file_name());
        let child = if meta.is_dir() {
            fs::create_dir(&dest_child).map_err(|err| err.to_string())?;
            copy_dir_recursive_inner(&src_child, &dest_child, depth + 1, mode)?
        } else {
            if matches!(mode, DirectoryCopyMode::Move) && !meta.is_file() {
                return Err("Cannot move special files across drives.".to_string());
            }
            copy_file_no_replace(&src_child, &dest_child)?;
            CopiedEntry::File
        };
        if matches!(mode, DirectoryCopyMode::Move) {
            children.push((entry.file_name(), child));
        }
    }
    Ok(CopiedEntry::Directory(children))
}

#[tauri::command]
fn desktop_delete_directory(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    path: String,
    recursive: bool,
) -> Result<(), String> {
    reject_nul_in_path(&path)?;
    let canonical = allowlist.ensure_within_allowed_roots(Path::new(&path))?;
    reject_symlink_or_reparse(&path)?;
    let target = canonical;
    if !target.is_dir() {
        return Err("Directory does not exist.".to_string());
    }
    if recursive {
        fs::remove_dir_all(&target).map_err(|err| err.to_string())
    } else {
        fs::remove_dir(&target).map_err(|err| err.to_string())
    }
}

#[tauri::command]
fn desktop_open_path_in_explorer(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    path: String,
) -> Result<(), String> {
    if path.contains("://") {
        return Err("Invalid path.".to_string());
    }
    reject_nul_in_path(&path)?;
    allowlist.ensure_within_allowed_roots(Path::new(&path))?;
    // canonicalize は symlink/ジャンクションを辿ってしまうため、辿る前に対象そのものを検査する。
    reject_symlink_or_reparse(&path)?;
    let target = PathBuf::from(&path);
    let canonical = fs::canonicalize(&target).map_err(|err| err.to_string())?;
    if !canonical.is_dir() {
        return Err("Path is not a directory.".to_string());
    }
    let canonical_str = canonical.to_string_lossy();
    // BUG-RS-101: UNC verbatim パス \\?\UNC\server\share\... を strip_prefix(r"\\?\") だけで処理すると
    // "UNC\server\share\..." という壊れた文字列になり Explorer が開けない。UNC を先に検出して \\ プレフィックスへ復元する。
    let cleaned: String = if let Some(rest) = canonical_str.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = canonical_str.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        canonical_str.to_string()
    };
    // SEC-CMD-001: bare "explorer" 名で起動すると PATH 解決に依存し PATH 先取り攻撃に弱い。
    // %SystemRoot% から絶対パスを組み立てて起動する（取得できない場合のみ bare 名にフォールバック）。
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| String::from(r"C:\Windows"));
    let explorer_path = format!(r"{}\explorer.exe", system_root.trim_end_matches('\\'));
    Command::new(explorer_path)
        .arg(&cleaned)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn desktop_open_external_url(url: String) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Err("Only http/https URLs can be opened.".to_string());
    }
    if url.contains('\0') || url.chars().any(|ch| ch.is_control()) {
        return Err("Invalid URL.".to_string());
    }
    // SEC-CMD-001: bare "rundll32" 名で起動すると PATH 解決に依存。System32 配下を明示する。
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| String::from(r"C:\Windows"));
    let rundll32_path = format!(
        r"{}\System32\rundll32.exe",
        system_root.trim_end_matches('\\')
    );
    Command::new(rundll32_path)
        .arg("url.dll,FileProtocolHandler")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string())
}

// The app WebView only ever shows the bundled HTML. Any top-level navigation away from the
// app origin (a link or image map that slipped past the preview's link handling) would put
// a remote page inside the app window, where it cannot call desktop_force_close_window and
// the close button stops working. External pages go through desktop_open_external_url.
// `dev_server` is the page origin `tauri dev` serves from; it is only passed in dev builds.
fn is_app_navigation_allowed(url: &tauri::Url, dev_server: Option<&tauri::Url>) -> bool {
    if dev_server.is_some_and(|dev_server| dev_server.origin() == url.origin()) {
        return true;
    }
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        _ => false,
    }
}

// In dev builds the WebView loads the page from the `tauri dev` server (build.devUrl, or the
// CLI's built-in server when devUrl is not set). Release builds never allow it.
fn app_dev_server_url<R: tauri::Runtime>(webview: &tauri::Webview<R>) -> Option<tauri::Url> {
    #[cfg(dev)]
    {
        webview.config().build.dev_url.clone()
    }
    #[cfg(not(dev))]
    {
        let _ = webview;
        None
    }
}

#[tauri::command]
fn desktop_get_launch_file_path(allowlist: tauri::State<'_, WorkspaceAllowlist>) -> Option<String> {
    let arg = std::env::args().nth(1)?;
    if reject_nul_in_path(&arg).is_err() {
        return None;
    }
    let candidate = PathBuf::from(&arg);
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let absolute = if candidate.is_absolute() {
        candidate
    } else {
        cwd.join(candidate)
    };
    if !absolute.is_file() {
        return None;
    }
    if !is_markdown_file(&absolute) {
        return None;
    }
    let normalized = path_to_string(&absolute);
    if reject_symlink_or_reparse(&normalized).is_err() {
        return None;
    }
    // File-association / argv launch is an OS-mediated open; authorize the parent folder.
    let _ = allowlist.authorize_workspace_path(&absolute);
    Some(normalized)
}

// LAUNCH-RS-001: フロントエンドは desktop_frontend_ready の成功直後にこれを呼ぶ。
// 別インスタンス起動イベント（desktop-open-launch-paths）を取りこぼした場合でも、
// このキューから同じパス集合を回収できるようにするための二重経路。
#[tauri::command]
fn desktop_take_pending_launch_paths(
    state: tauri::State<'_, PendingLaunchPathsState>,
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
) -> Vec<String> {
    let mut queue = state
        .paths
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let paths = std::mem::take(&mut *queue);
    for path in &paths {
        let _ = allowlist.authorize_workspace_path(Path::new(path));
    }
    paths
}

#[tauri::command]
fn desktop_force_close_window<R: tauri::Runtime>(window: tauri::Window<R>) -> Result<(), String> {
    window.destroy().map_err(|err| err.to_string())
}

#[tauri::command]
fn desktop_frontend_ready(state: tauri::State<'_, CloseGuardState>) -> Result<(), String> {
    state.frontend_ready.store(true, Ordering::Release);
    Ok(())
}

fn should_prevent_close(frontend_ready: bool) -> bool {
    frontend_ready
}

#[tauri::command]
fn desktop_get_file_directory(
    allowlist: tauri::State<'_, WorkspaceAllowlist>,
    file_path: String,
) -> Result<DesktopDirectoryListing, String> {
    reject_nul_in_path(&file_path)?;
    let path = Path::new(&file_path);
    allowlist.ensure_within_allowed_roots(path)?;
    reject_symlink_or_reparse(&file_path)?;
    if !path.is_file() {
        return Err("Expected a regular file.".to_string());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "File has no parent directory".to_string())?;
    allowlist.ensure_within_allowed_roots(parent)?;
    collect_markdown_files(parent)
}

fn inspect_drag_drop_path(path: &Path) -> Result<&'static str, String> {
    let metadata = fs::symlink_metadata(path).map_err(|err| err.to_string())?;
    if metadata.file_type().is_symlink() {
        return Err("Symbolic links are not accepted for drag and drop.".to_string());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("Reparse points are not accepted for drag and drop.".to_string());
        }
    }
    if metadata.is_dir() {
        Ok("dir")
    } else if metadata.is_file() {
        Ok("file")
    } else {
        Err("The dropped path is not a regular file or directory.".to_string())
    }
}

// LAUNCH-RS-005: WebView2 のデータ位置を identifier から切り離して固定するための名前。
// 指定が無い場合の既定は %LOCALAPPDATA%\<identifier> になるため、LAUNCH-RS-002 で
// identifier を配置別へ書き換えると、exe 隣に userdata を作れない配置（MSIX の
// 読み取り専用インストール先など）で保存先が別フォルダへ移り、既に配布済みの版を
// 使っているユーザーの localStorage（テーマ・履歴・最後に開いたフォルダ・表示モード）
// が空になる。0.3.3 までが使っていた名前をそのまま定数として持ち、以後は identifier に
// 依存せずこのフォルダを指し続ける。**この値は変更しない。**
const LEGACY_WEBVIEW_DATA_DIR_NAME: &str = "com.ishizakahiroshi.offline-md-editor-viewer";

// exe 隣に userdata を作れないときの保存先を返す。読み取り専用の配置でも
// 既配布版と同じフォルダを指すことが目的。
fn fallback_webview_data_dir(local_app_data: Option<&str>) -> Option<PathBuf> {
    let base = local_app_data?;
    if base.is_empty() {
        return None;
    }
    Some(PathBuf::from(base).join(LEGACY_WEBVIEW_DATA_DIR_NAME))
}

fn configure_portable_userdata() {
    let exe_path = match std::env::current_exe() {
        Ok(path) => path,
        Err(_) => return,
    };
    let exe_dir = match exe_path.parent() {
        Some(dir) => dir.to_path_buf(),
        None => return,
    };
    let userdata = exe_dir.join("offline-md-editor-viewer-userdata");
    if fs::create_dir_all(&userdata).is_ok() {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &userdata);
        return;
    }
    // ポータブル配置に書けない場合のみ、既配布版と同じ固定フォルダへ明示的に寄せる。
    let local_app_data = std::env::var("LOCALAPPDATA").ok();
    if let Some(fallback) = fallback_webview_data_dir(local_app_data.as_deref()) {
        if fs::create_dir_all(&fallback).is_ok() {
            std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &fallback);
        }
    }
}

// FNV-1a 64bit。std::collections::hash_map::DefaultHasher はハッシュアルゴリズムの詳細を
// rustc バージョン間で保証しないため、配置別 identifier のように同一プロセス内で
// 決定的な値が要る用途には使わない。新規依存を増やさず数行で書ける自前実装で足りる。
fn fnv1a64(data: &[u8]) -> u64 {
    const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
    const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut hash = FNV_OFFSET_BASIS;
    for byte in data {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

// LAUNCH-RS-002: tauri-plugin-single-instance の Windows 実装は、排他キー（mutex / window
// class 名）を app.config().identifier だけから作る。Store 版・portable 版・開発版はすべて
// 同じ identifier（com.ishizakahiroshi.offline-md-editor-viewer）を使うため、素のまま渡すと
// 別フォルダに置かれた別配置のコピー同士が誤って単一インスタンスに統合されてしまう。
// exe が置かれているディレクトリを正規化してハッシュへ混ぜ込み、配置ごとに別の
// identifier へ分離する。大文字小文字とパス区切りの違いは同一の配置とみなすため、
// ハッシュ計算前に小文字化しバックスラッシュを '/' へそろえる。
fn placement_scoped_identifier(base: &str, exe_dir: &str) -> String {
    let normalized_exe_dir = exe_dir.to_ascii_lowercase().replace('\\', "/");
    let hash = fnv1a64(normalized_exe_dir.as_bytes());
    format!("{base}-p{hash:016x}")
}

// LAUNCH-RS-003: 上限に達した状態で新規パスが届いた場合は新規パスを破棄し、既存キューは
// そのまま保持する。大量の外部起動が連続する異常系でもメモリ増加を止めつつ、
// フロントエンドが起動した時点で最初に受け取った要求（ユーザーが最初に開こうとした
// ファイル）から順に開けることを優先するため、後着ではなく先着を残す設計にした。
const MAX_PENDING_LAUNCH_PATHS: usize = 64;

fn push_pending_launch_path(queue: &mut Vec<String>, path: String) {
    if queue.iter().any(|existing| existing == &path) {
        return;
    }
    if queue.len() >= MAX_PENDING_LAUNCH_PATHS {
        return;
    }
    queue.push(path);
}

// LAUNCH-RS-004: 2 本目の起動から届いた argv を、既存画面へ渡してよいパスの集合へ絞り込む。
// argv[0]（実行ファイル自身のパス）は対象外。相対パスは cwd を基準に解決し、引数は
// シェルコマンドとして解釈しない（単なるパス文字列としてのみ扱う）。既存のパス検証ヘルパ
// （reject_nul_in_path → is_file → is_markdown_file → reject_symlink_or_reparse）を
// そのまま流用し、1 つでも弾かれたパスは黙って捨てる。
fn resolve_secondary_instance_launch_paths(argv: &[String], cwd: &str) -> Vec<String> {
    let cwd_path = PathBuf::from(cwd);
    let mut seen = std::collections::HashSet::new();
    let mut resolved = Vec::new();
    for arg in argv.iter().skip(1) {
        if reject_nul_in_path(arg).is_err() {
            continue;
        }
        let candidate = PathBuf::from(arg);
        let absolute = if candidate.is_absolute() {
            candidate
        } else {
            cwd_path.join(candidate)
        };
        if !absolute.is_file() {
            continue;
        }
        if !is_markdown_file(&absolute) {
            continue;
        }
        let normalized = path_to_string(&absolute);
        if reject_symlink_or_reparse(&normalized).is_err() {
            continue;
        }
        if seen.insert(normalized.clone()) {
            resolved.push(normalized);
        }
    }
    resolved
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    configure_portable_userdata();

    // LAUNCH-RS-002: identifier を配置別へ書き換えてから .run(context) へ渡す。
    // config_mut() は tauri 2.11 で public かつ安定 API。
    let mut context = tauri::generate_context!();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf))
        .map(|dir| path_to_string(&dir))
        .unwrap_or_default();
    let scoped_identifier = placement_scoped_identifier(&context.config().identifier, &exe_dir);
    context.config_mut().identifier = scoped_identifier;

    let run_result = tauri::Builder::default()
        .manage(CloseGuardState::default())
        .manage(PendingLaunchPathsState::default())
        .manage(WorkspaceAllowlist::load())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("app-navigation-guard")
                .on_navigation(|webview, url| {
                    is_app_navigation_allowed(url, app_dev_server_url(webview).as_ref())
                })
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            // 2 本目の起動から届いたパスを既存ウィンドウへ渡す。フロントエンド準備前は
            // ペンディングキューへ積み、準備済みならイベントで即時通知する。
            let paths = resolve_secondary_instance_launch_paths(&argv, &cwd);
            if !paths.is_empty() {
                let allowlist = app.state::<WorkspaceAllowlist>();
                for path in &paths {
                    let _ = allowlist.authorize_workspace_path(Path::new(path));
                }
                let frontend_ready = app
                    .state::<CloseGuardState>()
                    .frontend_ready
                    .load(Ordering::Acquire);
                if frontend_ready {
                    let _ = app.emit(
                        "desktop-open-launch-paths",
                        serde_json::json!({ "paths": paths }),
                    );
                } else {
                    let pending = app.state::<PendingLaunchPathsState>();
                    let mut queue = pending
                        .paths
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    for path in paths {
                        push_pending_launch_path(&mut queue, path);
                    }
                }
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop_open_file_dialog,
            desktop_save_file_dialog,
            desktop_open_directory_dialog,
            desktop_read_file_bytes,
            desktop_write_file_text,
            desktop_write_file_bytes,
            desktop_file_stamp,
            desktop_save_target_exists,
            desktop_create_png,
            desktop_rename_file,
            desktop_move_entry,
            desktop_copy_entry,
            desktop_delete_file,
            desktop_create_directory,
            desktop_create_file,
            desktop_delete_directory,
            desktop_open_path_in_explorer,
            desktop_open_external_url,
            desktop_get_launch_file_path,
            desktop_take_pending_launch_paths,
            desktop_force_close_window,
            desktop_frontend_ready,
            desktop_workspace_file_exists,
            desktop_get_file_directory,
            desktop_list_shallow_entries
        ])
        .on_window_event(|window, event| {
            match event {
                tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) => {
                    // Convert physical pixel position to logical (CSS) coordinates.
                    let scale = window.scale_factor().unwrap_or(1.0);
                    let lx = position.x / scale;
                    let ly = position.y / scale;

                    // Inspect the link itself before any path-following check. Reparse points and
                    // symlinks are rejected and the reason is sent to the frontend for display.
                    let mut entries = Vec::new();
                    let mut rejected = Vec::new();
                    let allowlist = window.app_handle().state::<WorkspaceAllowlist>();
                    for path in paths {
                        match inspect_drag_drop_path(path) {
                            Ok(kind) => {
                                // Drag-drop is OS-mediated; authorize so a subsequent
                                // copy/open invoke for the dropped path is allowed.
                                let _ = allowlist.authorize_workspace_path(path);
                                entries.push(
                                    serde_json::json!({ "path": path_to_string(path), "kind": kind }),
                                );
                            }
                            Err(reason) => rejected.push(serde_json::json!({
                                "path": path_to_string(path),
                                "reason": reason
                            })),
                        }
                    }

                    if entries.is_empty() && rejected.is_empty() {
                        return;
                    }

                    // For backward-compatibility keep "path" / "kind" pointing at the first entry.
                    let first_path = entries
                        .first()
                        .and_then(|entry| entry.get("path"))
                        .and_then(|value| value.as_str())
                        .unwrap_or_default();
                    let first_kind = entries
                        .first()
                        .and_then(|entry| entry.get("kind"))
                        .and_then(|value| value.as_str())
                        .unwrap_or_default();
                    let payload = serde_json::json!({
                        "path": first_path,
                        "kind": first_kind,
                        "paths": entries,
                        "rejected": rejected,
                        "position": { "x": lx, "y": ly }
                    });
                    let _ = window.emit("desktop-drag-drop", payload);
                }
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    // Before frontend readiness, native close remains available even if the webview
                    // failed to initialize. Only the ready handshake enables the async unsaved guard.
                    let frontend_ready = window
                        .app_handle()
                        .state::<CloseGuardState>()
                        .frontend_ready
                        .load(Ordering::Acquire);
                    if should_prevent_close(frontend_ready) {
                        api.prevent_close();
                    }
                }
                _ => {}
            }
        })
        .run(context);
    if let Err(err) = run_result {
        // windows_subsystem = "windows" 下では panic してもユーザーに無言クラッシュとして
        // 見えるため、stderr へ詳細を出してから明示的に異常終了する。WebView2 Runtime 不在
        // などの可能性をログに残す。BUG-RS-002。
        eprintln!(
            "Failed to start offline-md-editor-viewer: {}. \
             WebView2 Runtime が未導入の可能性があります。\
             https://developer.microsoft.com/microsoft-edge/webview2/ から導入してください。",
            err
        );
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{self, Cursor, Read};

    fn encode_path_header_value(path: &str) -> String {
        path.as_bytes()
            .iter()
            .map(|byte| format!("{:02X}", byte))
            .collect()
    }

    struct FailingReader;

    impl Read for FailingReader {
        fn read(&mut self, _buffer: &mut [u8]) -> io::Result<usize> {
            // `ErrorKind::Interrupted` is retried forever by `Read::read_to_end`'s default
            // implementation, so an always-failing reader must use a non-retried kind or
            // `bounded_reader_rejects_growth_past_limit` hangs instead of asserting.
            Err(io::Error::other("injected read error"))
        }
    }

    fn test_directory(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!(
            "offline-md-editor-viewer-{}-{}-{}",
            label,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&path).expect("create test directory");
        path
    }

    #[test]
    fn bounded_reader_rejects_growth_past_limit() {
        assert!(read_bounded(Cursor::new(Vec::<u8>::new()), Some(0), 2).is_ok());
        let bytes = read_bounded(Cursor::new(vec![1u8, 2, 3]), Some(2), 2);
        assert!(bytes.is_err());

        let bytes = read_bounded(Cursor::new(vec![1u8, 2]), Some(2), 2)
            .expect("small file should be readable");
        assert_eq!(bytes, vec![1u8, 2]);
        assert!(read_bounded(FailingReader, None, 2).is_err());
    }

    #[test]
    fn guarded_write_preserves_changed_disk_content() {
        use sha2::{Digest, Sha256};
        let root = test_directory("version-write");
        let path = root.join("document.md");
        fs::write(&path, b"current").unwrap();
        let stale = format!("{:x}", Sha256::digest(b"old"));
        for expected in [stale.as_str(), "new"] {
            let error = atomic_write_checked(&path, b"new", Some(expected)).unwrap_err();
            assert!(error.starts_with("FILE_CHANGED: "), "{expected}: {error}");
        }
        assert!(publish_new_bytes(&path, b"new png").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"current");
        let current = format!("{:x}", Sha256::digest(b"current"));
        atomic_write_checked(&path, b"new", Some(&current)).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");

        // Deleted after it was opened: reported as missing, and not created again silently.
        fs::remove_file(&path).unwrap();
        let error = atomic_write_checked(&path, b"newer", Some(&current)).unwrap_err();
        assert!(error.starts_with("FILE_NOT_FOUND: "), "{error}");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn no_clobber_copy_preserves_existing_destination() {
        let root = test_directory("copy");
        let source = root.join("source.md");
        let destination = root.join("destination.md");
        fs::write(&source, b"source").expect("write source");
        fs::write(&destination, b"destination").expect("write destination");

        let result = copy_file_no_replace(&source, &destination);
        assert!(result.is_err());
        assert_eq!(fs::read(&source).expect("read source"), b"source");
        assert_eq!(
            fs::read(&destination).expect("read destination"),
            b"destination"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn no_clobber_move_preserves_existing_destination() {
        let root = test_directory("move");
        let source = root.join("source.md");
        let destination = root.join("destination.md");
        fs::write(&source, b"source").expect("write source");
        fs::write(&destination, b"destination").expect("write destination");

        let result = move_without_replace(&source, &destination);
        assert!(result.is_err());
        assert_eq!(fs::read(&source).expect("read source"), b"source");
        assert_eq!(
            fs::read(&destination).expect("read destination"),
            b"destination"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(windows)]
    #[test]
    fn copies_and_cross_volume_moves_keep_the_download_mark() {
        let root = test_directory("zone-identifier");
        let mark = b"[ZoneTransfer]\r\nZoneId=3\r\n".to_vec();
        let marked = root.join("downloaded.md");
        fs::write(&marked, b"downloaded").unwrap();
        fs::write(stream_path(&marked, ZONE_IDENTIFIER_STREAM), &mark).unwrap();
        let plain = root.join("local.md");
        fs::write(&plain, b"local").unwrap();
        let read_mark = |path: &Path| fs::read(stream_path(path, ZONE_IDENTIFIER_STREAM)).ok();

        let copied = root.join("copied.md");
        copy_file_no_replace(&marked, &copied).unwrap();
        assert_eq!(fs::read(&copied).unwrap(), b"downloaded");
        assert_eq!(read_mark(&copied), Some(mark.clone()));

        let plain_copy = root.join("plain-copy.md");
        copy_file_no_replace(&plain, &plain_copy).unwrap();
        assert_eq!(read_mark(&plain_copy), None);

        let folder = root.join("folder");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("inner.md"), b"inner").unwrap();
        fs::write(
            stream_path(&folder.join("inner.md"), ZONE_IDENTIFIER_STREAM),
            &mark,
        )
        .unwrap();
        let folder_copy = root.join("folder-copy");
        copy_dir_recursive(&folder, &folder_copy, DirectoryCopyMode::Copy).unwrap();
        assert_eq!(read_mark(&folder_copy.join("inner.md")), Some(mark.clone()));

        let moved = root.join("moved.md");
        move_across_devices(&marked, &moved, false).unwrap();
        assert!(!marked.exists());
        assert_eq!(read_mark(&moved), Some(mark.clone()));

        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn copies_to_a_volume_without_streams_are_made_without_the_mark() {
        const ERROR_ACCESS_DENIED: i32 = 5;
        let mark = b"[ZoneTransfer]\r\nZoneId=3\r\n";
        // FAT/exFAT volumes and some shares refuse the stream name itself.
        for code in [50, 87, 123] {
            assert!(store_zone_identifier(Err(io::Error::from_raw_os_error(code)), mark).is_ok());
        }
        assert!(store_zone_identifier(
            Err(io::Error::from_raw_os_error(ERROR_ACCESS_DENIED)),
            mark
        )
        .is_err());
    }

    #[test]
    fn cross_volume_move_keeps_changes_after_publication() {
        for change in ["add", "edit", "single", "destination"] {
            let root = test_directory("move-race");
            let src = root.join("source");
            let dst = root.join("moved");
            let dir = change != "single";
            if dir {
                fs::create_dir_all(src.join("nested")).unwrap();
                fs::write(src.join("first"), b"keep").unwrap();
            }
            let (note, copy) = if dir {
                (src.join("nested/note"), dst.join("nested/note"))
            } else {
                (src.clone(), dst.clone())
            };
            fs::write(&note, b"old").unwrap();
            let result = move_across_devices_with(&src, &dst, dir, |tmp, target| {
                move_without_replace(tmp, target)?;
                match change {
                    "add" => fs::write(src.join("nested/extra"), b"new"),
                    "destination" => fs::write(&copy, b"new"),
                    _ => fs::write(&note, b"new"),
                }
            });
            assert!(result.is_err());
            if dir {
                assert_eq!(fs::read(src.join("first")).unwrap(), b"keep");
            }
            if change == "add" {
                assert_eq!(fs::read(src.join("nested/extra")).unwrap(), b"new");
            }
            let (original, moved) = match change {
                "add" => (b"old", b"old"),
                "destination" => (b"old", b"new"),
                _ => (b"new", b"old"),
            };
            assert_eq!(fs::read(note).unwrap(), original);
            assert_eq!(fs::read(copy).unwrap(), moved);
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn cross_volume_move_keeps_directory_containing_a_link() {
        let root = test_directory("move-link");
        let source = root.join("source");
        let nested = source.join("nested");
        let linked = nested.join("linked");
        let target = root.join("target");
        fs::create_dir_all(&nested).unwrap();
        fs::create_dir(&target).unwrap();
        fs::write(source.join("note.md"), b"original").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &linked).unwrap();
        #[cfg(windows)]
        // A junction exercises the Windows reparse-point path without administrator rights.
        assert!(Command::new("pwsh")
            .current_dir(&nested)
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "New-Item -ItemType Junction -Path linked -Target (Resolve-Path ../../target) -ErrorAction Stop | Out-Null"])
            .status().unwrap().success());

        let destination = root.join("moved");
        assert!(move_across_devices(&source, &destination, true).is_err());
        assert_eq!(fs::read(source.join("note.md")).unwrap(), b"original");
        assert!(fs::symlink_metadata(&linked).is_ok());
        assert!(reject_symlink_or_reparse(&path_to_string(&linked)).is_err());
        assert!(!destination.exists());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);

        let copied = root.join("copied");
        copy_dir_recursive(&source, &copied, DirectoryCopyMode::Copy).unwrap();
        assert_eq!(fs::read(copied.join("note.md")).unwrap(), b"original");
        assert!(!copied.join("nested/linked").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn case_only_rename_uses_a_temporary_sibling() {
        let root = test_directory("case-only");
        let source = root.join("README.md");
        let destination = root.join("readme.md");
        fs::write(&source, b"content").expect("write source");

        rename_without_replace(&source, &destination).expect("case-only rename");
        assert_eq!(
            fs::read(&destination).expect("read renamed file"),
            b"content"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn listing_warning_marks_partial_results() {
        let mut state = DirectoryListingState::default();
        record_listing_warning(&mut state, Path::new("folder"), "permission denied");
        assert!(state.truncated);
        assert_eq!(state.warnings.len(), 1);
    }

    #[test]
    fn raw_path_header_codec_round_trips_unicode_and_special_characters() {
        for path in [
            r"C:\資料 %25.md",
            r"C:\folder with spaces\note.md",
            r"C:\100%\日本語.md",
        ] {
            let encoded = encode_path_header_value(path);
            assert_eq!(
                decode_path_header_value(&encoded).expect("decode path"),
                path
            );
        }
        assert!(decode_path_header_value("").is_err());
        assert!(decode_path_header_value("0").is_err());
        assert!(decode_path_header_value("GG").is_err());
        assert!(decode_path_header_value("FF").is_err());
    }

    #[test]
    fn app_navigation_stays_on_the_app_origin() {
        let allowed = |url: &str| is_app_navigation_allowed(&tauri::Url::parse(url).unwrap(), None);
        assert!(allowed(
            "http://tauri.localhost/offline-md-editor-viewer.html"
        ));
        assert!(allowed(
            "https://tauri.localhost/offline-md-editor-viewer.html#heading"
        ));
        assert!(allowed("tauri://localhost/offline-md-editor-viewer.html"));
        assert!(!allowed("https://example.invalid/"));
        assert!(!allowed("http://tauri.localhost.example.invalid/"));
        assert!(!allowed("http://localhost/"));
        assert!(!allowed("tauri://example.invalid/"));
        assert!(!allowed("file:///C:/notes/a.md"));
        assert!(!allowed("data:text/html,x"));
    }

    #[test]
    fn app_navigation_allows_the_dev_server_only_when_one_is_given() {
        let dev_server = tauri::Url::parse("http://127.0.0.1:1430").unwrap();
        let allowed = |url: &str| {
            is_app_navigation_allowed(&tauri::Url::parse(url).unwrap(), Some(&dev_server))
        };
        assert!(allowed(
            "http://127.0.0.1:1430/offline-md-editor-viewer.html"
        ));
        assert!(allowed(
            "http://tauri.localhost/offline-md-editor-viewer.html"
        ));
        assert!(!allowed("http://127.0.0.1:1431/"));
        assert!(!allowed("https://127.0.0.1:1430/"));
        assert!(!allowed("https://example.invalid/"));
        assert!(!is_app_navigation_allowed(
            &tauri::Url::parse("http://127.0.0.1:1430/").unwrap(),
            None
        ));
    }

    #[test]
    fn close_guard_stays_disabled_until_frontend_ready() {
        assert!(!should_prevent_close(false));
        assert!(should_prevent_close(true));
    }

    #[test]
    fn fallback_webview_data_dir_pins_the_legacy_identifier_folder() {
        // identifier を配置別へ書き換えても、既配布版が使っていたフォルダを指し続ける。
        let dir = fallback_webview_data_dir(Some(concat!("C:/Us", "ers/example/AppData/Local")))
            .expect("fallback directory");
        assert!(dir.ends_with(LEGACY_WEBVIEW_DATA_DIR_NAME));
        assert_eq!(
            LEGACY_WEBVIEW_DATA_DIR_NAME,
            "com.ishizakahiroshi.offline-md-editor-viewer"
        );
        assert!(fallback_webview_data_dir(None).is_none());
        assert!(fallback_webview_data_dir(Some("")).is_none());
    }

    #[test]
    fn atomic_write_preserves_a_read_only_target_and_leaves_no_temp_file() {
        // C8-C3 の障害注入: 保存先が書けない状態でも原本を壊さず、一時ファイルも残さない。
        // Windows では読み取り専用の対象へ rename すると ACCESS_DENIED になる。
        let root = test_directory("atomic-write-readonly");
        let target = root.join("locked.md");
        let original = b"# original\n".to_vec();
        fs::write(&target, &original).expect("write target");
        let mut perms = fs::metadata(&target).expect("metadata").permissions();
        perms.set_readonly(true);
        fs::set_permissions(&target, perms).expect("set readonly");

        let error = atomic_write(&target, b"# replaced\n")
            .expect_err("writing to a read-only target must fail");
        assert!(error.starts_with("FILE_LOCKED: "), "{error}");

        let after = fs::read(&target).expect("read target");
        assert_eq!(after, original, "the original file must be preserved");

        let leftovers: Vec<_> = fs::read_dir(&root)
            .expect("read dir")
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(ATOMIC_WRITE_TEMP_PREFIX))
            .collect();
        assert!(
            leftovers.is_empty(),
            "no temporary file may be left behind: {leftovers:?}"
        );

        // 後始末。Windows では読み取り専用属性を落とさないと削除できない。
        // 本アプリは Windows 専用で、対象は temp 配下のテスト用ファイルに限られる。
        #[allow(clippy::permissions_set_readonly_false)]
        {
            let mut perms = fs::metadata(&target).expect("metadata").permissions();
            perms.set_readonly(false);
            let _ = fs::set_permissions(&target, perms);
        }
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_held_by_another_app_is_reported_as_locked_and_kept() {
        use sha2::{Digest, Sha256};
        use std::os::windows::fs::OpenOptionsExt;
        let root = test_directory("held-by-another-app");
        let path = root.join("document.md");
        fs::write(&path, b"current").unwrap();
        let current = format!("{:x}", Sha256::digest(b"current"));
        // 1 = other apps may only read it (FILE_SHARE_READ), 0 = they may not even read it.
        for share_mode in [1, 0] {
            let holder = fs::OpenOptions::new()
                .read(true)
                .share_mode(share_mode)
                .open(&path)
                .unwrap();
            let error = atomic_write_checked(&path, b"new", Some(&current)).unwrap_err();
            assert!(error.starts_with("FILE_LOCKED: "), "{share_mode}: {error}");
            drop(holder);
            assert_eq!(fs::read(&path).unwrap(), b"current");
            assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        }
        atomic_write_checked(&path, b"new", Some(&current)).unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn write_errors_carry_a_code_the_frontend_can_translate() {
        for (raw, prefix) in [
            (5, "FILE_LOCKED: "),
            (32, "FILE_LOCKED: "),
            (33, "FILE_LOCKED: "),
            (39, "DISK_FULL: "),
            (112, "DISK_FULL: "),
            (2, "FILE_NOT_FOUND: "),
            (3, "FILE_NOT_FOUND: "),
        ] {
            let text = describe_write_error(&io::Error::from_raw_os_error(raw));
            assert!(text.starts_with(prefix), "{raw}: {text}");
        }
        // Anything else keeps the text of the system.
        assert_eq!(
            describe_write_error(&io::Error::other("something else")),
            "something else"
        );
    }

    #[test]
    fn guarded_write_saves_a_file_whose_name_is_near_the_length_limit() {
        use sha2::{Digest, Sha256};
        let root = test_directory("long-name");
        // 250 characters: allowed for the file itself, but too long for a temporary
        // name built by appending a suffix to it.
        let name = format!("{}.md", "n".repeat(247));
        let path = root.join(&name);
        fs::write(&path, b"current").unwrap();
        let current = format!("{:x}", Sha256::digest(b"current"));
        atomic_write_checked(&path, b"saved", Some(&current)).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"saved");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn json_body_to_bytes_accepts_a_byte_array_and_rejects_anything_else() {
        // BUG-TAURI-RAW-REQUEST-001: JSON 経路で届いたバイト列を受けられること。
        let value = serde_json::json!([0, 1, 254, 255]);
        assert_eq!(json_body_to_bytes(&value).unwrap(), vec![0u8, 1, 254, 255]);
        assert_eq!(
            json_body_to_bytes(&serde_json::json!([])).unwrap(),
            Vec::<u8>::new()
        );

        // 範囲外・非整数・配列以外は拒否する。
        assert!(json_body_to_bytes(&serde_json::json!([256])).is_err());
        assert!(json_body_to_bytes(&serde_json::json!([-1])).is_err());
        assert!(json_body_to_bytes(&serde_json::json!([1.5])).is_err());
        assert!(json_body_to_bytes(&serde_json::json!(["a"])).is_err());
        assert!(json_body_to_bytes(&serde_json::json!({"bytes": [1]})).is_err());
        assert!(json_body_to_bytes(&serde_json::json!("not an array")).is_err());
    }

    #[test]
    fn placement_scoped_identifier_is_deterministic_and_placement_sensitive() {
        let base = "com.ishizakahiroshi.offline-md-editor-viewer";
        let first = placement_scoped_identifier(base, "C:/apps/one");
        let second = placement_scoped_identifier(base, "C:/apps/one");
        assert_eq!(first, second);

        let different = placement_scoped_identifier(base, "C:/apps/two");
        assert_ne!(first, different);
        assert!(first.starts_with(&format!("{base}-p")));
    }

    #[test]
    fn placement_scoped_identifier_normalizes_case_and_separators() {
        let base = "com.ishizakahiroshi.offline-md-editor-viewer";
        let backslash_upper = placement_scoped_identifier(base, r"C:\Apps\One");
        let forward_lower = placement_scoped_identifier(base, "c:/apps/one");
        assert_eq!(backslash_upper, forward_lower);
    }

    #[test]
    fn secondary_instance_launch_paths_filters_and_dedupes() {
        let root = test_directory("launch-argv");
        let markdown = root.join("note.md");
        fs::write(&markdown, b"# note").expect("write markdown");
        let rejected_ext = root.join("app.exe");
        fs::write(&rejected_ext, b"binary").expect("write rejected extension file");
        let missing = root.join("missing.md");

        let cwd = path_to_string(&root);
        let argv = vec![
            "offline-md-editor-viewer.exe".to_string(), // argv[0]: always excluded
            "note.md".to_string(),                      // relative: resolved against cwd
            path_to_string(&markdown),                  // absolute duplicate of the same file
            path_to_string(&rejected_ext),              // wrong extension: dropped
            path_to_string(&missing),                   // does not exist: dropped
        ];

        let resolved = resolve_secondary_instance_launch_paths(&argv, &cwd);
        assert_eq!(resolved, vec![path_to_string(&markdown)]);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn secondary_instance_launch_paths_returns_empty_for_argv0_only() {
        let resolved = resolve_secondary_instance_launch_paths(
            &["offline-md-editor-viewer.exe".to_string()],
            "C:/",
        );
        assert!(resolved.is_empty());
    }

    #[test]
    fn pending_launch_queue_deduplicates_paths() {
        let mut queue: Vec<String> = Vec::new();
        push_pending_launch_path(&mut queue, "a.md".to_string());
        push_pending_launch_path(&mut queue, "a.md".to_string());
        assert_eq!(queue, vec!["a.md".to_string()]);
    }

    #[test]
    fn pending_launch_queue_drops_new_entries_once_full() {
        let mut queue: Vec<String> = Vec::new();
        for index in 0..MAX_PENDING_LAUNCH_PATHS {
            push_pending_launch_path(&mut queue, format!("fill-{index}.md"));
        }
        assert_eq!(queue.len(), MAX_PENDING_LAUNCH_PATHS);

        push_pending_launch_path(&mut queue, "overflow.md".to_string());
        assert_eq!(queue.len(), MAX_PENDING_LAUNCH_PATHS);
        assert!(!queue.contains(&"overflow.md".to_string()));
        // The earliest entry must survive the overflow attempt.
        assert_eq!(queue.first(), Some(&"fill-0.md".to_string()));
    }

    #[test]
    fn path_within_root_rejects_sibling_prefix_lookalikes() {
        let root = Path::new("/workspace/notes");
        assert!(is_path_within_root(Path::new("/workspace/notes"), root));
        assert!(is_path_within_root(
            Path::new("/workspace/notes/a.md"),
            root
        ));
        assert!(is_path_within_root(
            Path::new("/workspace/notes/sub/b.md"),
            root
        ));
        assert!(!is_path_within_root(
            Path::new("/workspace/notes-other/a.md"),
            root
        ));
        assert!(!is_path_within_root(
            Path::new("/workspace/other/a.md"),
            root
        ));
        assert!(!is_path_within_root(Path::new("/workspace"), root));
    }

    #[test]
    fn allowlist_denies_paths_outside_authorized_roots() {
        let root = test_directory("allowlist-root");
        let inside = root.join("inside.md");
        fs::write(&inside, b"ok").expect("write inside");
        let outside_root = test_directory("allowlist-outside");
        let outside = outside_root.join("secret.md");
        fs::write(&outside, b"nope").expect("write outside");

        let allowlist = WorkspaceAllowlist::default();
        allowlist
            .authorize_workspace_path(&root)
            .expect("authorize root");

        assert!(allowlist.ensure_within_allowed_roots(&inside).is_ok());
        assert!(allowlist.ensure_within_allowed_roots(&outside).is_err());
        // Not-yet-created child under an authorized root must still be allowed (Save As).
        let newborn = root.join("newborn.md");
        assert!(allowlist.ensure_within_allowed_roots(&newborn).is_ok());

        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(outside_root);
    }

    #[cfg(windows)]
    #[test]
    fn allowlist_accepts_a_junction_folder_chosen_in_the_dialog() {
        let root = test_directory("allowlist-junction");
        let real = root.join("real");
        fs::create_dir(&real).unwrap();
        fs::write(real.join("note.md"), b"note").unwrap();
        // A junction exercises the Windows reparse-point path without administrator rights.
        assert!(Command::new("pwsh")
            .current_dir(&root)
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "New-Item -ItemType Junction -Path linked -Target (Resolve-Path real) -ErrorAction Stop | Out-Null"])
            .status().unwrap().success());
        let junction = root.join("linked");

        let allowlist = WorkspaceAllowlist::default();
        allowlist
            .authorize_workspace_path(&junction)
            .expect("a junction folder picked in the dialog is authorized");
        assert!(allowlist
            .ensure_within_allowed_roots(&junction.join("note.md"))
            .is_ok());
        assert!(allowlist
            .ensure_within_allowed_roots(&real.join("note.md"))
            .is_ok());
        // Direct operations on the link itself stay rejected.
        assert!(reject_symlink_or_reparse(&path_to_string(&junction)).is_err());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn allowlist_keeps_remembered_folders_that_are_missing_at_startup() {
        let root = test_directory("allowlist-persist");
        let present = root.join("present");
        let later = root.join("later");
        fs::create_dir(&present).unwrap();
        fs::create_dir(&later).unwrap();
        let missing = path_to_string(&root.join("unplugged-drive-folder"));
        let persist = root.join(WORKSPACE_ROOTS_FILE_NAME);
        fs::write(
            &persist,
            format!("{}\n{}\n", missing, path_to_string(&present)),
        )
        .unwrap();

        let allowlist = WorkspaceAllowlist::load_from(Some(persist.clone()));
        assert!(allowlist.ensure_within_allowed_roots(&present).is_ok());
        allowlist.authorize_workspace_path(&later).unwrap();
        let saved = fs::read_to_string(&persist).unwrap();
        let lines: Vec<&str> = saved.lines().collect();
        assert!(
            lines.contains(&missing.as_str()),
            "a folder that is missing now must stay remembered: {lines:?}"
        );
        assert_eq!(lines.len(), 3);

        // The total stays within the cap even with unresolved lines.
        for index in 0..MAX_WORKSPACE_ROOTS {
            let folder = root.join(format!("folder-{index}"));
            fs::create_dir(&folder).unwrap();
            allowlist.authorize_workspace_path(&folder).unwrap();
        }
        let saved = fs::read_to_string(&persist).unwrap();
        assert_eq!(saved.lines().count(), MAX_WORKSPACE_ROOTS);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn allowlist_empty_rejects_until_authorized() {
        let root = test_directory("allowlist-empty");
        let file = root.join("note.md");
        fs::write(&file, b"x").expect("write");
        let allowlist = WorkspaceAllowlist::default();
        assert!(allowlist.ensure_within_allowed_roots(&file).is_err());
        allowlist
            .authorize_workspace_path(&file)
            .expect("authorize via file parent");
        assert!(allowlist.ensure_within_allowed_roots(&file).is_ok());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn file_stamp_checks_allowlist_links_and_missing_files() {
        let root = test_directory("file-stamp-root");
        let outside = test_directory("file-stamp-outside");
        let file = root.join("note.md");
        let outside_file = outside.join("secret.md");
        let missing = root.join("gone.md");
        fs::write(&file, b"hello stamp").unwrap();
        fs::write(&outside_file, b"outside").unwrap();

        let allowlist = WorkspaceAllowlist::default();
        allowlist.authorize_workspace_path(&root).unwrap();

        let present = read_file_stamp_in_allowlist(&allowlist, &path_to_string(&file)).unwrap();
        assert!(present.exists);
        assert_eq!(present.size, 11);
        assert!(present.modified > 0);

        let absent = read_file_stamp_in_allowlist(&allowlist, &path_to_string(&missing)).unwrap();
        assert!(!absent.exists);
        assert_eq!(absent.size, 0);
        assert_eq!(absent.modified, 0);

        let denied =
            read_file_stamp_in_allowlist(&allowlist, &path_to_string(&outside_file)).unwrap_err();
        assert!(denied.starts_with("NOT_AUTHORIZED:"), "{denied}");

        let nul_err = read_file_stamp_in_allowlist(&allowlist, "bad\0path.md").unwrap_err();
        assert_eq!(nul_err, "Invalid path.");

        #[cfg(windows)]
        {
            let target_dir = root.join("real-dir");
            fs::create_dir(&target_dir).unwrap();
            assert!(Command::new("pwsh")
                .current_dir(&root)
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "New-Item -ItemType Junction -Path linked-dir -Target (Resolve-Path real-dir) -ErrorAction Stop | Out-Null",
                ])
                .status()
                .unwrap()
                .success());
            let linked = root.join("linked-dir");
            let link_err =
                read_file_stamp_in_allowlist(&allowlist, &path_to_string(&linked)).unwrap_err();
            assert!(
                link_err.contains("Reparse") || link_err.contains("Symbolic"),
                "{link_err}"
            );
        }

        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(outside);
    }
}
