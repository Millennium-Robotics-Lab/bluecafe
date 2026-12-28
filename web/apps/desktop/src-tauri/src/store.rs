//! Desktop documents use the same wire records as Unity and the Node adapter.
//! Native code owns destinations. The editor validates geometry and catalog
//! references with Core before passing a layout across the command boundary.
use crate::{migration::Preview, pack::strict_json};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
use tempfile::NamedTempFile;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

pub(crate) type Result<T> = std::result::Result<T, String>;
pub(crate) const RECOVERY: &str = "automatic-recovery.json";
pub(crate) const PREVIOUS: &str = "automatic-recovery.json.previous";
const MAX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_REVISION: u64 = (1 << 53) - 1;

pub(crate) fn guid() -> String {
    Uuid::new_v4().simple().to_string()
}
pub(crate) fn valid_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|c| c.is_ascii_hexdigit())
}
fn id(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| valid_id(s))
        .ok_or_else(|| "Expected a saved-cafe or document GUID.".into())
}
fn revision(v: &Value) -> Result<u64> {
    v.as_u64()
        .filter(|r| *r <= MAX_REVISION)
        .ok_or_else(|| "Invalid document revision.".into())
}
fn timestamp() -> Result<String> {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .map_err(|e| e.to_string())
}
pub(crate) fn check_path(path: &Path) -> Result<()> {
    if !path.is_absolute() || path.components().any(|c| c == Component::ParentDir) {
        return Err("Expected an absolute local path without parent traversal.".into());
    }
    crate::pack::reject_links(path)
}
pub(crate) fn exists(path: &Path) -> Result<bool> {
    check_path(path)?;
    path.try_exists().map_err(|e| e.to_string())
}
pub(crate) fn read_bytes(path: &Path) -> Result<Vec<u8>> {
    check_path(path)?;
    crate::pack::read(path, MAX_BYTES).map_err(|e| e.to_string())
}
pub(crate) fn read_json(path: &Path) -> Result<Value> {
    let bytes = read_bytes(path)?;
    strict_json(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))
}
pub(crate) fn atomic(path: &Path, bytes: &[u8], create_only: bool) -> Result<()> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Cafe record exceeds 8 MiB.".into());
    }
    check_path(path)?;
    let folder = path.parent().ok_or("Missing destination folder.")?;
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let mut temp = NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
    temp.write_all(bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    if create_only {
        temp.persist_noclobber(path)
    } else {
        temp.persist(path)
    }
    .map_err(|e| e.to_string())?;
    // After the atomic rename, reporting failure would make callers roll back
    // committed work. Directory sync is best effort on filesystems without it.
    #[cfg(unix)]
    let _ = fs::File::open(folder).and_then(|dir| dir.sync_all());
    Ok(())
}

fn number(v: &Value) -> Result<f64> {
    v.as_f64()
        .filter(|n| (*n as f32).is_finite())
        .ok_or_else(|| "Expected a finite coordinate.".into())
}
fn name(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Choose a nonempty name or identity.".into())
}
pub(crate) fn check_layout(layout: &Value) -> Result<()> {
    let room = &layout["room"];
    let w = number(&room["width"])?;
    let d = number(&room["depth"])?;
    let h = number(&room["wallHeight"])?;
    let grid = number(&room["grid"])?;
    if w > 1000.0 || d > 1000.0 || grid > w.min(d) || grid as f32 <= 0.0 || h as f32 <= 0.0 {
        return Err("Invalid room dimensions or grid.".into());
    }
    if layout.get("name").is_some_and(|s| !s.is_string()) {
        return Err("Invalid layout name.".into());
    }
    match layout["version"].as_u64() {
        Some(1) => {
            for key in ["centerX", "centerZ"] {
                if room.get(key).is_some_and(|v| v.as_f64() != Some(0.0)) {
                    return Err("Room center requires a version 2 layout.".into());
                }
            }
            for key in ["areas", "openings"] {
                if layout
                    .get(key)
                    .is_some_and(|v| v.as_array().is_none_or(|a| !a.is_empty()))
                {
                    return Err("Geometry requires a version 2 layout.".into());
                }
            }
        }
        Some(2) => {
            number(&room["centerX"])?;
            number(&room["centerZ"])?;
            let mut ids = HashSet::new();
            for area in layout["areas"]
                .as_array()
                .ok_or("Expected an areas array.")?
            {
                if !ids.insert(name(&area["id"])?) {
                    return Err("Duplicate area identity.".into());
                }
                name(&area["name"])?;
                for field in ["flooringId", "wallpaperId", "color"] {
                    if area.get(field).is_some_and(|v| !v.is_string()) {
                        return Err(format!("Invalid area {field}."));
                    }
                }
                let vertices = area["vertices"]
                    .as_array()
                    .ok_or("Expected area vertices.")?;
                if !(3..=256).contains(&vertices.len()) {
                    return Err("Expected 3 to 256 area vertices.".into());
                }
                for p in vertices {
                    number(&p["x"])?;
                    number(&p["z"])?;
                    if number(&p["y"])? != 0.0 {
                        return Err("Expected an area vertex on the floor.".into());
                    }
                }
            }
            ids.clear();
            for op in layout["openings"]
                .as_array()
                .ok_or("Expected an openings array.")?
            {
                let span = match op["wallId"].as_str() {
                    Some("left" | "right") => d,
                    Some("front" | "back") => w,
                    _ => return Err("Invalid opening wall.".into()),
                };
                let along = number(&op["along"])?;
                let width = number(&op["width"])?;
                let bottom = number(&op["bottom"])?;
                let height = number(&op["height"])?;
                if !ids.insert(name(&op["id"])?)
                    || width <= 0.0
                    || height <= 0.0
                    || bottom < 0.0
                    || bottom + height > h + 0.0001
                    || along < width / 2.0 - 0.0001
                    || along + width / 2.0 > span + 0.0001
                {
                    return Err("Invalid wall opening.".into());
                }
            }
        }
        _ => return Err("Expected layout version 1 or 2.".into()),
    }
    let mut instances = HashSet::new();
    for item in layout["instances"]
        .as_array()
        .ok_or("Expected an instances array.")?
    {
        name(&item["furnitureId"])?;
        number(&item["position"]["x"])?;
        number(&item["position"]["z"])?;
        let y = number(&item["position"]["y"])?;
        if !instances.insert(name(&item["instanceId"])?)
            || !(0.0..=h).contains(&y)
            || !matches!(item["quarterTurns"].as_u64(), Some(0..=3))
            || item.get("wallId").is_some_and(|v| !v.is_string())
            || item
                .get("legacyWallFootprint")
                .is_some_and(|v| !v.is_boolean())
        {
            return Err("Invalid or duplicate furniture instance.".into());
        }
        for field in ["wallAlong", "wallGridPhase"] {
            if let Some(value) = item.get(field) {
                number(value)?;
            }
        }
    }
    Ok(())
}

pub(crate) fn read_cafe(path: &Path) -> Result<Value> {
    let record = read_json(path)?;
    if record["version"].as_u64() != Some(1)
        || path.file_stem().and_then(|v| v.to_str()) != Some(id(&record["cafeId"])?)
    {
        return Err("Cafe identity differs from its filename or version is unsupported.".into());
    }
    name(&record["name"])?;
    check_layout(&record["layout"])?;
    Ok(record)
}
pub(crate) fn read_recovery(path: &Path) -> Result<Value> {
    let record = read_json(path)?;
    if record["version"].as_u64() != Some(1) {
        return Err("Unsupported recovery version.".into());
    }
    id(&record["documentId"])?;
    if !record["cafeId"].is_null() && record["cafeId"] != "" {
        id(&record["cafeId"])?;
    }
    revision(&record["revision"])?;
    check_layout(&record["layout"])?;
    Ok(record)
}
pub(crate) fn scan_library(folder: &Path) -> Result<(Vec<Value>, Vec<String>)> {
    let mut cafes = Vec::new();
    let mut issues = Vec::new();
    if exists(folder)? {
        for file in fs::read_dir(folder).map_err(|e| e.to_string())? {
            let path = file.map_err(|e| e.to_string())?.path();
            if path.extension().and_then(|v| v.to_str()) != Some("json")
                || !path
                    .file_stem()
                    .and_then(|v| v.to_str())
                    .is_some_and(valid_id)
            {
                continue;
            }
            match read_cafe(&path) {
                Ok(record) => cafes.push(record),
                Err(err) => issues.push(format!("{}: {err}", path.display())),
            }
        }
    }
    cafes.sort_by_cached_key(|v| {
        (
            v["name"].as_str().unwrap().to_uppercase(),
            v["cafeId"].to_string(),
        )
    });
    issues.sort();
    Ok((cafes, issues))
}

pub(crate) fn normalize_roots(roots: &Value) -> Result<Vec<String>> {
    let mut normalized = Vec::new();
    let mut seen = HashSet::new();
    for raw in roots.as_array().ok_or("Expected packRoots array.")? {
        let path = Path::new(name(raw)?);
        if !path.is_absolute()
            || path.components().any(|c| c == Component::ParentDir)
            || name(raw)?.contains('\0')
        {
            return Err("Expected absolute prepared pack paths.".into());
        }
        let path = path
            .components()
            .collect::<PathBuf>()
            .to_string_lossy()
            .to_string();
        let key = if cfg!(windows) {
            path.to_uppercase()
        } else {
            path.clone()
        };
        if seen.insert(key) {
            normalized.push(path);
            if normalized.len() > 64 {
                return Err("Select up to 64 prepared folders.".into());
            }
        }
    }
    Ok(normalized)
}
pub(crate) fn read_settings(root: &Path) -> Result<Value> {
    let path = root.join("settings.json");
    let mut data = if exists(&path)? {
        read_json(&path)?
    } else {
        json!({"version":2,"packRoots":[]})
    };
    let roots = match data["version"].as_u64() {
        Some(1) => match data["packRoot"].as_str() {
            Some(s) if s.trim().is_empty() => vec![],
            Some(s) => normalize_roots(&json!([s]))?,
            None => return Err("Missing legacy packRoot.".into()),
        },
        Some(2) => normalize_roots(&data["packRoots"])?,
        _ => return Err("Expected settings version 1 or 2.".into()),
    };
    for field in ["emptyCafeId", "defaultCafeId", "cafeStoragePath"] {
        if data.get(field).is_none() {
            data[field] = json!("");
        } else if !data[field].is_string() {
            return Err(format!("Expected a string for {field}."));
        }
    }
    data["version"] = json!(2);
    data["packRoot"] = json!(roots.first().cloned().unwrap_or_default());
    data["packRoots"] = json!(roots);
    Ok(data)
}
pub(crate) fn library_path(root: &Path, settings: &Value) -> PathBuf {
    match settings["cafeStoragePath"].as_str() {
        Some(s) if !s.trim().is_empty() => PathBuf::from(s),
        _ => root.join("cafes"),
    }
}
pub(crate) fn protect_roots(root: &Path, data: &Value) -> Result<()> {
    let library = library_path(root, data);
    check_path(&library)?;
    for source in normalize_roots(&data["packRoots"])? {
        let under = |folder: &Path| {
            if cfg!(windows) {
                Path::new(&folder.to_string_lossy().to_uppercase())
                    .starts_with(source.to_uppercase())
            } else {
                folder.starts_with(&source)
            }
        };
        if under(root)
            || under(&library)
            || under(&root.join("migration-backups"))
            || under(&root.join("pack-snapshots"))
        {
            return Err("Cafe storage cannot be inside a prepared asset pack.".into());
        }
    }
    Ok(())
}

pub struct Store {
    root: PathBuf,
    invalidated: HashMap<String, u64>,
    pub(crate) previews: HashMap<String, Preview>,
}

impl Store {
    pub fn new(root: PathBuf) -> Result<Self> {
        check_path(&root)?;
        let store = Store {
            root,
            invalidated: HashMap::new(),
            previews: HashMap::new(),
        };
        store.recover_migration()?;
        Ok(store)
    }
    pub fn root(&self) -> &Path {
        &self.root
    }
    pub fn settings(&self) -> Result<Value> {
        let data = read_settings(&self.root)?;
        protect_roots(&self.root, &data)?;
        Ok(data)
    }
    pub(crate) fn save_settings(&self, data: &Value) -> Result<()> {
        protect_roots(&self.root, data)?;
        let path = self.root.join("settings.json");
        let backup = self.root.join("settings.v1.backup.json");
        if exists(&path)? && !exists(&backup)? && read_json(&path)?["version"] == 1 {
            atomic(&backup, &read_bytes(&path)?, true)?;
        }
        atomic(&path, data.to_string().as_bytes(), false)
    }
    pub fn set_roots(&mut self, roots: Vec<String>) -> Result<()> {
        let mut data = self.settings()?;
        let roots = normalize_roots(&json!(roots))?;
        data["packRoot"] = json!(roots.first().cloned().unwrap_or_default());
        data["packRoots"] = json!(roots);
        self.save_settings(&data)
    }
    pub fn set_library(&mut self, folder: PathBuf) -> Result<Value> {
        check_path(&folder)?;
        if folder.ancestors().any(|p| p.join("catalog.json").is_file()) {
            return Err("Choose a cafe library outside prepared packs.".into());
        }
        let mut data = self.settings()?;
        data["cafeStoragePath"] = json!(folder.to_str().ok_or("Invalid cafe folder name.")?);
        protect_roots(&self.root, &data)?;
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let mut probe = NamedTempFile::new_in(&folder).map_err(|e| e.to_string())?;
        probe
            .write_all(b".")
            .and_then(|_| probe.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        probe.close().map_err(|e| e.to_string())?;
        self.save_settings(&data)?;
        Ok(data)
    }
    pub fn cafes_root(&self) -> Result<PathBuf> {
        Ok(library_path(&self.root, &self.settings()?))
    }
    pub fn cafe_path(&self, cafe_id: &str) -> Result<PathBuf> {
        if !valid_id(cafe_id) {
            return Err("Expected a saved-cafe GUID.".into());
        }
        let path = self.cafes_root()?.join(format!("{cafe_id}.json"));
        check_path(&path)?;
        Ok(path)
    }
    fn load(&self, cafe_id: &str) -> Result<Value> {
        read_cafe(&self.cafe_path(cafe_id)?)
    }
    fn list(&self) -> Result<Vec<Value>> {
        Ok(scan_library(&self.cafes_root()?)?.0)
    }
    fn save(&self, layout: &Value, cafe_id: Option<&str>) -> Result<Value> {
        check_layout(layout)?;
        let title = name(&layout["name"])?;
        let key = cafe_id.map(str::to_owned).unwrap_or_else(guid);
        let path = self.cafe_path(&key)?;
        let mut record = if cafe_id.is_some() {
            read_cafe(&path)
                .map_err(|e| format!("Cannot update this cafe. Save a new copy. {e}"))?
        } else {
            json!({"version":1,"cafeId":key})
        };
        if self.list()?.iter().any(|v| {
            v["cafeId"] != key && v["name"].as_str().unwrap().to_uppercase() == title.to_uppercase()
        }) {
            return Err("Another saved cafe has this name.".into());
        }
        record["name"] = json!(title);
        record["updatedUtc"] = json!(timestamp()?);
        record["layout"] = layout.clone();
        atomic(&path, record.to_string().as_bytes(), cafe_id.is_none())?;
        Ok(record)
    }
    fn startup(&self, mut layout: Value) -> Result<Value> {
        check_layout(&layout)?;
        if layout["instances"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["furnitureId"] != "1" && i["furnitureId"] != "2")
        {
            return Err("The starter may contain only the original floor and wall.".into());
        }
        let mut settings = self.settings()?;
        for key in ["defaultCafeId", "emptyCafeId"] {
            let selected = settings[key].as_str().unwrap();
            if valid_id(selected) && exists(&self.cafe_path(selected)?)? {
                let cafe = self.load(selected)?;
                if key == "emptyCafeId" {
                    settings["defaultCafeId"] = cafe["cafeId"].clone();
                    self.save_settings(&settings)?;
                }
                return Ok(cafe);
            }
        }
        let names: HashSet<_> = self
            .list()?
            .iter()
            .map(|v| v["name"].as_str().unwrap().to_uppercase())
            .collect();
        let mut title = "Empty room".to_string();
        let mut suffix = 2;
        while names.contains(&title.to_uppercase()) {
            title = format!("Empty room ({suffix})");
            suffix += 1;
        }
        layout["name"] = json!(title);
        let cafe = self.save(&layout, None)?;
        settings["emptyCafeId"] = cafe["cafeId"].clone();
        settings["defaultCafeId"] = cafe["cafeId"].clone();
        if let Err(error) = self.save_settings(&settings) {
            fs::remove_file(self.cafe_path(id(&cafe["cafeId"])?)?)
                .map_err(|e| format!("{error}. Cannot remove new starter: {e}"))?;
            return Err(error);
        }
        Ok(cafe)
    }
    fn delete(&self, cafe_id: &str, typed_name: &Value) -> Result<Value> {
        let record = self.load(cafe_id)?;
        if record["name"] != *typed_name {
            return Err("Type the exact saved cafe name to confirm deletion.".into());
        }
        let path = self.cafe_path(cafe_id)?;
        let before = self.settings()?;
        let mut next = before.clone();
        if next["emptyCafeId"] == cafe_id {
            next["emptyCafeId"] = json!("");
        }
        if next["defaultCafeId"] == cafe_id {
            next["defaultCafeId"] = next["emptyCafeId"].clone();
        }
        if before != next {
            self.save_settings(&next)?;
        }
        if let Err(error) = fs::remove_file(path) {
            if before != next {
                self.save_settings(&before)?;
            }
            return Err(error.to_string());
        }
        Ok(json!({"deleted":true}))
    }
    fn recovery(&self) -> Result<Value> {
        for filename in [RECOVERY, PREVIOUS] {
            let path = self.root.join(filename);
            if exists(&path)?
                && let Ok(work) = read_recovery(&path)
            {
                return Ok(work);
            }
        }
        Ok(Value::Null)
    }
    fn write_recovery(&self, input: &Value) -> Result<Value> {
        let doc = id(&input["documentId"])?;
        let rev = revision(&input["revision"])?;
        if !input["cafeId"].is_null() {
            id(&input["cafeId"])?;
        }
        if !input["externalPath"].is_null() && !input["externalPath"].is_string() {
            return Err("Invalid external recovery destination.".into());
        }
        check_layout(&input["layout"])?;
        let current = self.recovery()?;
        if self.invalidated.get(doc).is_some_and(|n| *n >= rev)
            || current["documentId"] == doc && revision(&current["revision"])? >= rev
        {
            return Ok(json!({"written":false}));
        }
        let data = json!({"version":1,"documentId":doc,"revision":rev,"writtenUtc":timestamp()?,
            "layout":input["layout"],"cafeId":input["cafeId"],"externalPath":input["externalPath"]});
        let latest = self.root.join(RECOVERY);
        if exists(&latest)? && read_recovery(&latest).is_ok() {
            atomic(&self.root.join(PREVIOUS), &read_bytes(&latest)?, false)?;
        }
        atomic(&latest, data.to_string().as_bytes(), false)?;
        Ok(json!({"written":true}))
    }
    // During an update the editor drains and pauses recovery writes. A failed
    // install can resume writes at this same revision.
    pub(crate) fn remove_recovery(&self, doc: &str, rev: u64) -> Result<()> {
        for filename in [PREVIOUS, RECOVERY] {
            let path = self.root.join(filename);
            if exists(&path)?
                && let Ok(work) = read_recovery(&path)
                && work["documentId"] == doc
                && revision(&work["revision"])? <= rev
            {
                fs::remove_file(path).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }
    fn clear_recovery(&mut self, input: &Value) -> Result<Value> {
        let doc = id(&input["documentId"])?;
        let rev = input
            .get("revision")
            .map(revision)
            .transpose()?
            .unwrap_or(MAX_REVISION);
        self.remove_recovery(doc, rev)?;
        let limit = self.invalidated.entry(doc.to_owned()).or_insert(0);
        *limit = (*limit).max(rev);
        Ok(json!({"cleared":true}))
    }
    pub fn request(&mut self, path: &str, method: &str, data: Value) -> Result<Value> {
        if let Some(key) = path.strip_prefix("cafes/") {
            return match method {
                "GET" => self.load(key),
                "PATCH" => {
                    let mut record = self.load(key)?;
                    let title = name(&data["name"])?.trim();
                    if record["name"] == title {
                        return Ok(record);
                    }
                    record["layout"]["name"] = json!(title);
                    self.save(&record["layout"], Some(key))
                }
                "DELETE" => self.delete(key, &data["name"]),
                _ => Err("Unsupported cafe operation.".into()),
            };
        }
        match (method, path) {
            ("GET", "settings") => {
                let mut settings = self.settings()?;
                let (_, issues) = scan_library(&library_path(&self.root, &settings))?;
                settings["libraryIssues"] = json!(issues);
                Ok(settings)
            }
            ("PATCH", "settings") => {
                let mut settings = self.settings()?;
                if let Some(v) = data.get("defaultCafeId") {
                    if v != "" {
                        self.load(id(v)?)?;
                    }
                    settings["defaultCafeId"] = v.clone();
                }
                if let Some(v) = data.get("migrationDeferred") {
                    settings["migrationDeferred"] =
                        json!(v.as_bool().ok_or("Expected a boolean.")?);
                }
                self.save_settings(&settings)?;
                Ok(settings)
            }
            ("GET", "startup") => self.startup(data["layout"].clone()),
            ("GET", "cafes") => self.list().map(Value::Array),
            ("POST", "cafes") => self.save(
                &data["layout"],
                if data["cafeId"].is_null() {
                    None
                } else {
                    Some(id(&data["cafeId"])?)
                },
            ),
            ("GET", "recovery") => self.recovery(),
            ("PUT", "recovery") => self.write_recovery(&data),
            ("DELETE", "recovery") => self.clear_recovery(&data),
            _ => Err("Unsupported desktop storage operation.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(title: &str) -> Value {
        json!({"version":1,"name":title,"room":{"width":12,"depth":12,"wallHeight":4.8,"grid":0.6},"instances":[]})
    }

    #[test]
    fn legacy_settings_keep_the_original_bytes_and_extensions() -> Result<()> {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::new(temp.path().canonicalize().unwrap())?;
        let legacy = json!({"version":1, "packRoot":store.root.join("original"), "custom":{"retained":true}});
        let bytes = serde_json::to_vec_pretty(&legacy).unwrap();
        let backup = store.root.join("settings.v1.backup.json");
        fs::write(store.root.join("settings.json"), &bytes).unwrap();
        assert_eq!(store.settings()?["packRoots"], json!([legacy["packRoot"]]));
        assert!(!backup.exists());
        store.set_roots(vec![])?;
        store.request(
            "settings",
            "PATCH",
            json!({"migrationDeferred":true,"cafeStoragePath":"/unselected"}),
        )?;
        let latest = store.settings()?;
        assert_eq!(latest["custom"], legacy["custom"]);
        assert_eq!(latest["cafeStoragePath"], "");
        assert_eq!(latest["migrationDeferred"], true);
        assert_eq!(latest["version"], 2);
        assert_eq!(read_bytes(&backup)?, bytes);
        assert!(store.set_library(PathBuf::new()).is_err());
        Ok(())
    }

    #[test]
    fn startup_is_stable_and_exact_delete_repairs_references() -> Result<()> {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::new(temp.path().canonicalize().unwrap())?;
        let first = store.save(&layout("Empty room"), None)?;
        let starter = store.startup(layout("Untitled"))?;
        assert_eq!(starter["name"], "Empty room (2)");
        let saved = store.request("cafes", "POST", json!({"layout":layout("Momo")}))?;
        let key = id(&saved["cafeId"])?;
        store.request("settings", "PATCH", json!({"defaultCafeId":key}))?;
        let path = format!("cafes/{key}");
        assert!(
            store
                .request(&path, "PATCH", json!({"name":"EMPTY ROOM"}))
                .is_err()
        );
        let renamed = store.request(&path, "PATCH", json!({"name":"  新しいカフェ  "}))?;
        assert_eq!(renamed["layout"]["name"], "新しいカフェ");
        let mut store = Store::new(store.root.clone())?;
        assert_eq!(store.startup(layout(""))?, renamed);
        assert!(
            store
                .request(&path, "DELETE", json!({"name":"Momo"}))
                .is_err()
        );
        assert_eq!(store.load(key)?, renamed);
        store.request(&path, "DELETE", json!({"name":renamed["name"]}))?;
        assert!(store.save(&layout("Existing"), Some(key)).is_err());
        assert_eq!(store.startup(layout(""))?, starter);
        store.delete(id(&starter["cafeId"])?, &starter["name"])?;
        assert_ne!(store.startup(layout(""))?["cafeId"], starter["cafeId"]);
        assert_eq!(store.load(id(&first["cafeId"])?)?, first);
        Ok(())
    }

    #[test]
    fn invalid_edits_cannot_replace_existing_data_or_escape_the_library() -> Result<()> {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::new(temp.path().canonicalize().unwrap())?;
        let record = store.save(&layout("A"), None)?;
        let key = id(&record["cafeId"])?;
        for value in [Value::Null, json!("3"), json!(1e50)] {
            let mut candidate = layout("A");
            candidate["instances"] = json!([{
                "instanceId":"test", "furnitureId":"123", "quarterTurns":1,
                "position":{"x":value, "y":1, "z":2}
            }]);
            assert!(store.save(&candidate, Some(key)).is_err());
        }
        assert!(store.cafe_path("../settings").is_err());
        assert!(
            store
                .set_roots(vec![store.root.to_string_lossy().into_owned()])
                .is_err()
        );
        let pack = store.root.join("packs").join("original");
        store.set_roots(vec![pack.to_string_lossy().into_owned()])?;
        assert!(store.set_library(pack.join("cafes")).is_err());
        assert!(!pack.exists());
        let before = store.cafe_path(key)?;
        store.set_library(store.root.join("別のフォルダー"))?;
        assert!(store.list()?.is_empty());
        assert_eq!(read_cafe(&before)?, record);
        Ok(())
    }

    #[test]
    fn recovery_preserves_last_good_record_and_blocks_late_writes() -> Result<()> {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::new(temp.path().canonicalize().unwrap())?;
        let doc = guid();
        let work = |n| json!({"documentId":doc,"revision":n,"layout":layout("Work"),"externalPath":"opaque"});
        store.request("recovery", "PUT", work(4))?;
        store.remove_recovery(work(4)["documentId"].as_str().unwrap(), 4)?;
        assert!(store.recovery()?.is_null());
        assert_eq!(store.write_recovery(&work(4))?["written"], true);
        store.request("recovery", "PUT", work(6))?;
        assert_eq!(store.write_recovery(&work(5))?["written"], false);
        for rev in [7, 8] {
            fs::write(store.root.join(RECOVERY), "{truncated").unwrap();
            let recovered = store.request("recovery", "GET", Value::Null)?;
            assert_eq!(recovered["revision"], 4);
            assert_eq!(recovered["externalPath"], "opaque");
            store.write_recovery(&work(rev))?;
        }
        store.clear_recovery(&work(8))?;
        assert!(store.recovery()?.is_null());
        assert_eq!(store.write_recovery(&work(8))?["written"], false);
        assert_eq!(store.write_recovery(&work(9))?["written"], true);
        store.request("recovery", "DELETE", json!({"documentId":doc}))?;
        assert_eq!(store.write_recovery(&work(10))?["written"], false);
        assert!(Store::new(store.root.clone())?.recovery()?.is_null());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_and_duplicate_keys() -> Result<()> {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let store = Store::new(temp.path().canonicalize().unwrap())?;
        let cafe = store.save(&layout("Test"), None)?;
        let target = store.cafe_path(id(&cafe["cafeId"])?)?;
        let link = guid();
        symlink(&target, store.cafe_path(&link)?).unwrap();
        assert!(store.delete(&link, &cafe["name"]).is_err());
        assert_eq!(store.list()?, vec![cafe]);
        fs::write(
            store.root.join("settings.json"),
            r#"{"version":1,"version":2,"packRoots":[]}"#,
        )
        .unwrap();
        assert!(store.settings().is_err());
        Ok(())
    }
}
