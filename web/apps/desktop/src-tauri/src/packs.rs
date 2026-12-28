//! Desktop equivalent of the web development server's Pack.loadMany.
//! Stage is read-only. Only a successful re-scan and settings transaction
//! replaces the live resources, so failed or stale changes keep working.
mod formats;
pub(crate) use formats::image as validate_png;
mod merge;
mod snapshots;

use crate::pack::{MAX_ANIMATION, MAX_FILE, Pack, digest, read, reject_links, relative};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, String>;
type Verified = HashSet<(&'static str, String)>;

struct Source {
    pack: Pack,
    catalog: Value,
    raw: Option<String>,
    hashes: BTreeMap<String, String>,
    info: Value,
}

impl Source {
    fn new(pack: Pack) -> Self {
        let info = json!({
            "sourceId":pack.source_id, "root":pack.root,"region":"","gameVersion":"",
            "fingerprint":"","available":false,"itemCount":0,"availableCount":0,
            "animationCount":0,"animationStatuses":{},"meshCount":0,"imageCount":0,
        });
        Self {
            pack,
            info,
            catalog: Value::Null,
            raw: None,
            hashes: BTreeMap::new(),
        }
    }
    fn items(&self) -> &[Value] {
        self.catalog["items"].as_array().map_or(&[], Vec::as_slice)
    }
    fn summary(&mut self) {
        for key in ["region", "gameVersion"] {
            self.info[key] = self.catalog[key].as_str().unwrap_or_default().into();
        }
        let mut statuses = BTreeMap::new();
        let (mut available, mut animated) = (0, 0);
        for item in self.items() {
            if item["available"] == true {
                available += 1;
            }
            if item["animationPath"].is_string() {
                animated += 1;
            }
            if let Some(status) = item["animationStatus"].as_str().filter(|s| *s != "none") {
                *statuses.entry(status).or_insert(0) += 1;
            }
        }
        self.info["animationStatuses"] = json!(statuses);
        self.info["itemCount"] = json!(self.items().len());
        self.info["availableCount"] = available.into();
        self.info["animationCount"] = animated.into();
    }
    fn unavailable(self, data: &Path, error: String, require_known: bool) -> Result<Self> {
        let mut offline = Source::new(Pack::new(self.pack.root)?);
        offline.info["error"] = json!(error);
        if let Err(e) = offline.restore(data) {
            if require_known {
                return Err(e);
            }
            offline.info["error"] = json!(format!("{error} Retained catalog: {e}"));
        }
        if require_known && offline.catalog.is_null() {
            return Err(format!("{error} No retained catalog is available."));
        }
        offline.summary();
        Ok(offline)
    }
    fn verify(&mut self, verified: &mut Verified) -> Result<()> {
        let root = &self.pack.root;
        let raw = read(&root.join("catalog.json"), MAX_FILE)
            .map_err(|e| format!("Cannot read catalog.json in {}: {e}", root.display()))?;
        let (mut catalog, files) = formats::catalog(&raw)
            .map_err(|e| format!("Invalid prepared catalog in {}: {e}", root.display()))?;
        self.pack.files.insert("catalog.json".into(), digest(&raw));
        let mut hash = Sha256::new();
        hash.update(b"BlueCafe.PreparedPack.v1\n");
        hash.update(&raw);
        self.info["meshCount"] = json!(files.values().filter(|r| r.mesh).count());
        self.info["imageCount"] = json!(files.values().filter(|r| r.image).count());
        let mut errors = HashMap::new();
        // JavaScript sorts resource keys by UTF-16 code units.
        let mut paths = files.into_iter().collect::<Vec<_>>();
        paths.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
        for (path, role) in paths {
            let absolute = root.join(&path);
            reject_links(&absolute)?;
            let mut checksum = "missing".to_owned();
            let result = match read(&absolute, MAX_FILE) {
                Ok(bytes) => {
                    checksum = digest(&bytes);
                    if role.mesh {
                        validate(verified, "mesh", &checksum, &bytes, formats::mesh)
                    } else if role.image {
                        validate(verified, "png", &checksum, &bytes, formats::image)
                    } else {
                        Ok(())
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::InvalidInput => {
                    return Err(format!("Expected a regular file of at most 64 MiB: {path}"));
                }
                Err(e) => Err(e.to_string()),
            };
            if let Err(e) = result {
                errors.insert(
                    path.clone(),
                    format!("Missing or invalid source file {path}: {e}"),
                );
            } else if role.mesh || role.image {
                self.pack.files.insert(path.clone(), checksum.clone());
            }
            hash.update(format!("\n{path}\n{checksum}"));
            self.hashes.insert(path, checksum);
        }
        for item in catalog["items"].as_array_mut().unwrap() {
            self.inspect_animation(item, &mut hash, verified);
            availability(item, &errors);
        }
        self.info["fingerprint"] = format!("{:x}", hash.finalize()).into();
        self.info["available"] = true.into();
        self.catalog = catalog;
        self.raw = Some(String::from_utf8(raw).map_err(|e| e.to_string())?);
        Ok(())
    }
    fn inspect_animation(&mut self, item: &mut Value, hash: &mut Sha256, verified: &mut Verified) {
        let explicit = item.as_object_mut().unwrap().remove("animationPath");
        let id = item["id"].as_str().unwrap().to_owned();
        item["animationStatus"] = json!("none");
        item["animationReason"] = json!("No animation sidecar was supplied.");
        let mut hashes = String::new();
        let result = (|| -> Result<()> {
            let fallback = format!("Animations/{id}.anim.json");
            let raw = match &explicit {
                Some(path) => path.as_str().ok_or("Invalid animation path.")?,
                None => &fallback,
            };
            let path = relative(raw).map_err(|_| format!("Unsafe animation path: {raw}"))?;
            if !path.ends_with(".json") {
                return Err(format!("Expected animation JSON: {path}"));
            }
            let file = self.pack.root.join(path);
            reject_links(&file)?;
            if explicit.is_none() && !file.exists() {
                return Ok(());
            }
            let bytes = read(&file, MAX_ANIMATION).map_err(|e| format!("{path}: {e}"))?;
            let checksum = digest(&bytes);
            hashes.push_str(&checksum);
            let animation = formats::animation(&bytes, item)?;
            let status = animation["status"].as_str().unwrap();
            item["animationStatus"] = status.into();
            let reasons = ["unsupportedReasons", "missingDependencies"]
                .iter()
                .flat_map(|key| animation[key].as_array().into_iter().flatten())
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ");
            if matches!(status, "unsupported" | "missing_dependency") {
                item["animationReason"] = format!("{status}: {reasons}").into();
                return Ok(());
            }
            let mut seen = HashSet::new();
            let mut textures = Vec::new();
            for track in animation["screenTracks"].as_array().into_iter().flatten() {
                let raw = track["texturePath"].as_str().unwrap();
                if !seen.insert(raw) {
                    continue;
                }
                let key = relative(raw).map_err(|_| format!("Unsafe texture path: {raw}"))?;
                if !key.ends_with(".png") {
                    return Err(format!("Expected PNG texture: {key}"));
                }
                let file = self.pack.root.join(key);
                reject_links(&file)?;
                let png = read(&file, MAX_FILE).map_err(|e| format!("{key}: {e}"))?;
                let image_hash = digest(&png);
                hashes.push_str(&image_hash);
                validate(verified, "png", &image_hash, &png, formats::image)
                    .map_err(|e| format!("{key}: {e}"))?;
                textures.push((key.to_owned(), image_hash));
            }
            self.pack.files.extend(textures);
            self.pack.files.insert(path.into(), checksum);
            self.hashes
                .insert(format!("animation:{id}"), digest(&hashes));
            item["animationPath"] = path.into();
            if reasons.is_empty() {
                item.as_object_mut().unwrap().remove("animationReason");
            } else {
                item["animationReason"] = reasons.into();
            }
            Ok(())
        })();
        // Absent implicit files return above without entering the fingerprint.
        if let Err(error) = result {
            item["animationStatus"] = json!("unavailable");
            item["animationReason"] = error.into();
        }
        if item["animationStatus"] != "none" {
            hash.update(format!("\nanimation:{id}\n{hashes}"));
        }
    }
}

fn validate(
    verified: &mut Verified,
    kind: &'static str,
    checksum: &str,
    bytes: &[u8],
    check: fn(&[u8]) -> Result<()>,
) -> Result<()> {
    let key = (kind, checksum.to_owned());
    if !verified.contains(&key) {
        check(bytes)?;
        verified.insert(key);
    }
    Ok(())
}

fn availability(item: &mut Value, errors: &HashMap<String, String>) {
    let mut problems = Vec::<String>::new();
    if item["available"] != true {
        problems.push("The prepared catalog declares this item unavailable.".into());
    } else if let Some(parts) = item["parts"].as_array().filter(|parts| !parts.is_empty()) {
        for part in parts {
            let mesh = part["meshJsonPath"].as_str().unwrap();
            if mesh.is_empty() {
                problems.push("Missing mesh JSON. Raw model import is unsupported.".into());
            }
            for path in std::iter::once(mesh).chain(
                part["materials"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|m| m["texturePath"].as_str()),
            ) {
                if let Some(error) = errors.get(path)
                    && !problems.contains(error)
                {
                    problems.push(error.clone());
                }
            }
        }
    } else {
        problems.push("No prepared mesh parts were supplied.".into());
    }
    item["available"] = problems.is_empty().into();
    let thumbnail = item["thumbnailPath"].as_str().unwrap();
    let has_thumbnail = !thumbnail.is_empty() && !errors.contains_key(thumbnail);
    if !has_thumbnail {
        let error = errors
            .get(thumbnail)
            .cloned()
            .unwrap_or_else(|| "No thumbnail was supplied.".into());
        if !problems.contains(&error) {
            problems.push(error);
        }
    }
    item["thumbnailAvailable"] = has_thumbnail.into();
    item["diagnostics"] = json!(problems);
}

struct Library {
    info: Value,
    sources: Vec<Source>,
}
impl Library {
    fn scan(
        roots: Vec<String>,
        data: &Path,
        verified: &mut Verified,
        startup: bool,
    ) -> Result<Self> {
        if roots.len() > 64 {
            return Err("Select up to 64 prepared folders.".into());
        }
        let mut sources = vec![];
        let mut seen = HashSet::new();
        for path in roots {
            let root: PathBuf = Path::new(&path).components().collect();
            let pack = Pack::new(root)?;
            if !seen.insert(pack.source_id.clone()) {
                continue;
            }
            let snapshot_dir = data.join("pack-snapshots");
            let overlaps = if cfg!(windows) {
                Path::new(&snapshot_dir.to_string_lossy().to_uppercase())
                    .starts_with(pack.root.to_string_lossy().to_uppercase())
            } else {
                snapshot_dir.starts_with(&pack.root)
            };
            if overlaps {
                return Err("Application data cannot be written inside a prepared pack.".into());
            }
            let mut source = Source::new(pack);
            if let Err(error) = reject_links(&source.pack.root) {
                if !startup {
                    return Err(error);
                }
                source = source.unavailable(data, error, false)?;
            } else if let Err(error) = source.verify(verified) {
                if !startup && source.pack.root.try_exists().unwrap_or(true) {
                    return Err(error);
                }
                source = source.unavailable(data, error, !startup)?;
            } else {
                source.summary();
            }
            sources.push(source);
        }
        let info = match merge::compose(&sources) {
            Ok(info) => info,
            Err(error) if startup => {
                // Do not select a winner or overwrite the last known coherent
                // snapshots. Keep all folders visible so the user can relink.
                let message =
                    format!("{error}. Catalog disabled. Verify or relink the configured folders.");
                sources = sources
                    .into_iter()
                    .map(|source| source.unavailable(data, message.clone(), false))
                    .collect::<Result<_>>()?;
                match merge::compose(&sources) {
                    Ok(info) => info,
                    Err(e) => {
                        // Independently saved snapshots may also conflict.
                        for source in &mut sources {
                            source.catalog = Value::Null;
                            source.info["error"] =
                                json!(format!("{message} Retained catalogs also conflict: {e}"));
                            source.summary();
                        }
                        merge::compose(&sources)?
                    }
                }
            }
            Err(error) => return Err(error),
        };
        Ok(Self { info, sources })
    }
    fn roots(&self) -> Vec<String> {
        self.sources
            .iter()
            .map(|s| s.pack.root.to_str().unwrap().to_owned())
            .collect()
    }
}
struct Stage {
    id: String,
    roots: Vec<String>,
    fingerprint: Value,
}
pub struct Bank {
    active: Library,
    data: PathBuf,
    stage: Option<Stage>,
    verified: Verified,
}
impl Bank {
    pub fn load(roots: Vec<String>, data: &Path) -> Result<Self> {
        let mut verified = Verified::new();
        let active = Library::scan(roots, data, &mut verified, true)?;
        active.commit(data, |_| Ok(()))?;
        Ok(Self {
            active,
            data: data.to_owned(),
            stage: None,
            verified,
        })
    }
    pub fn roots(&self) -> Vec<String> {
        self.active.roots()
    }
    pub fn info(&self) -> Value {
        self.active.info.clone()
    }
    pub fn resource(&self, source: &str, path: &str) -> io::Result<Vec<u8>> {
        self.active
            .sources
            .iter()
            .find(|s| s.pack.source_id == source)
            .ok_or(io::ErrorKind::NotFound)?
            .pack
            .resource(path)
    }
    pub fn stage(&mut self, roots: Vec<String>) -> Result<Value> {
        self.stage = None;
        let mut next = Library::scan(roots, &self.data, &mut self.verified, false)?;
        let stage = Stage {
            id: uuid::Uuid::new_v4().to_string(),
            roots: next.roots(),
            fingerprint: next.info["fingerprint"].clone(),
        };
        next.info["stageId"] = json!(stage.id);
        self.stage = Some(stage);
        Ok(next.info)
    }
    pub fn adopt(
        &mut self,
        stage_id: &str,
        persist: impl FnOnce(Vec<String>) -> Result<()>,
    ) -> Result<Value> {
        if self.stage.as_ref().is_none_or(|s| s.id != stage_id) {
            return Err("Verify folders again.".into());
        }
        let stage = self.stage.take().unwrap();
        let next = Library::scan(stage.roots, &self.data, &mut self.verified, false)?;
        if next.info["fingerprint"] != stage.fingerprint {
            return Err("Pack files changed. Verify folders again.".into());
        }
        next.commit(&self.data, persist)?;
        self.active = next;
        Ok(self.info())
    }
}

#[cfg(test)]
mod tests;
