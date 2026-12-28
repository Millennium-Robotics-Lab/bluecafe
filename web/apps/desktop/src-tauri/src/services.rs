//! Paths enter through a native picker or saved settings. Renderer requests
//! carry a verified source ID. Open files use process-local destination tokens.
use crate::{
    pack::{digest, read, strict_json},
    packs::Bank,
    store::{self, Result, Store, atomic, check_layout, check_path, guid, normalize_roots},
};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

struct Destination {
    path: PathBuf,
    hash: String,
}

pub struct Services {
    _profile: File,
    pub store: Store,
    pub bank: Bank,
    selected: HashSet<String>,
    destinations: HashMap<String, Destination>,
}

fn field<'a>(data: &'a Value, key: &str) -> Result<&'a str> {
    data[key].as_str().ok_or_else(|| format!("Missing {key}."))
}

fn contains(root: &Path, path: &Path) -> bool {
    if cfg!(windows) {
        Path::new(&path.to_string_lossy().to_uppercase())
            .starts_with(root.to_string_lossy().to_uppercase())
    } else {
        path.starts_with(root)
    }
}

fn examples() -> Result<Value> {
    let mut records = Vec::new();
    for (id, bytes) in [
        (
            "abydos",
            include_bytes!("../../../../examples/abydos.json").as_slice(),
        ),
        (
            "library",
            include_bytes!("../../../../examples/library.json").as_slice(),
        ),
        (
            "momo",
            include_bytes!("../../../../examples/momo.json").as_slice(),
        ),
        (
            "ship",
            include_bytes!("../../../../examples/ship.json").as_slice(),
        ),
    ] {
        let layout = strict_json(bytes)?;
        check_layout(&layout)?;
        records.push(json!({"id":id,"name":layout["name"],"layout":layout}));
    }
    Ok(Value::Array(records))
}

impl Services {
    pub fn new(root: PathBuf) -> Result<Self> {
        check_path(&root)?;
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        let lock = root.join("desktop.lock");
        check_path(&lock)?;
        let profile = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(lock)
            .map_err(|e| e.to_string())?;
        profile
            .try_lock()
            .map_err(|_| "Cannot lock this profile. Close the other BlueCafe window first.")?;
        let store = Store::new(root)?;
        let roots = normalize_roots(&store.settings()?["packRoots"])?;
        let bank = Bank::load(roots.clone(), store.root())?;
        Ok(Self {
            _profile: profile,
            store,
            bank,
            selected: roots.into_iter().collect(),
            destinations: HashMap::new(),
        })
    }

    pub fn select_pack(&mut self, folder: PathBuf) -> Result<Value> {
        check_path(&folder)?;
        if !folder.is_dir() {
            return Err("Choose a prepared pack directory.".into());
        }
        let path = folder
            .into_os_string()
            .into_string()
            .map_err(|_| "Invalid folder name.")?;
        self.selected.insert(path.clone());
        Ok(json!(path))
    }

    fn writable(&self, path: &Path, library: bool) -> Result<()> {
        check_path(path)?;
        if self
            .selected
            .iter()
            .any(|root| contains(Path::new(root), path))
            || (!library
                && (contains(self.store.root(), path) || contains(&self.store.cafes_root()?, path)))
            || path
                .ancestors()
                .skip(1)
                .any(|p| p.join("catalog.json").is_file())
        {
            return Err("Choose a destination outside packs and managed app storage.".into());
        }
        Ok(())
    }

    pub fn open_file(&mut self, path: PathBuf, bind: bool) -> Result<Value> {
        if path
            .extension()
            .is_none_or(|e| !e.eq_ignore_ascii_case("json"))
        {
            return Err("Choose a JSON layout or cafe.".into());
        }
        let bytes = read(&path, 8 << 20).map_err(|e| e.to_string())?;
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| "Expected UTF-8 JSON.")?
            .trim_start_matches('\u{feff}');
        let token = if bind {
            self.writable(&path, false)?;
            let token = guid();
            self.destinations.insert(
                token.clone(),
                Destination {
                    path: path.clone(),
                    hash: digest(&bytes),
                },
            );
            Some(token)
        } else {
            None
        };
        Ok(json!({"token":token,"text":text,"path":path}))
    }

    // Keep the prior library destination if its folder changes under an open cafe.
    pub fn change_library(&mut self, folder: PathBuf, data: &Value) -> Result<Value> {
        self.writable(&folder, true)?;
        let previous = if let Some(id) = data["cafeId"].as_str() {
            let path = self.store.cafe_path(id)?;
            if path.parent() == Some(&folder) {
                return Ok(Value::Null);
            }
            let bytes = store::read_bytes(&path)?;
            let token = guid();
            self.destinations.insert(
                token.clone(),
                Destination {
                    path: path.clone(),
                    hash: digest(bytes),
                },
            );
            json!({"token":token,"path":path})
        } else {
            Value::Null
        };
        self.store.set_library(folder)?;
        Ok(previous)
    }

    fn save_bound(&mut self, data: &Value) -> Result<Value> {
        let token = field(data, "token")?;
        let file = self
            .destinations
            .get(token)
            .ok_or("Reopen the file to authorize this destination.")?;
        let path = file.path.clone();
        self.writable(&path, true)?;
        let original = read(&path, 8 << 20).map_err(|e| e.to_string())?;
        if digest(&original) != file.hash {
            return Err("The file changed outside BlueCafe. Export a copy or reopen it.".into());
        }
        let mut value = strict_json(
            original
                .strip_prefix(&[0xef, 0xbb, 0xbf])
                .unwrap_or(&original),
        )?;
        let layout = &data["layout"];
        check_layout(layout)?;
        let now = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .map_err(|e| e.to_string())?;
        if value.get("layout").is_some() {
            if value["version"] != 1 || !store::valid_id(field(&value, "cafeId")?) {
                return Err("Invalid saved cafe envelope.".into());
            }
            value["layout"] = layout.clone();
            value["name"] = layout["name"].clone();
            value["updatedUtc"] = json!(now);
        } else {
            value = layout.clone()
        }
        let bytes = serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())?;
        atomic(&path, &bytes, false)?;
        self.destinations.get_mut(token).unwrap().hash = digest(bytes);
        Ok(json!({"cafeId":value["cafeId"],"name":layout["name"],"layout":layout,"updatedUtc":now}))
    }

    pub fn export_file(&self, path: PathBuf, data: &Value) -> Result<()> {
        self.writable(&path, false)?;
        if self.destinations.values().any(|d| d.path == path) {
            return Err("Export to a separate file.".into());
        }
        if let Some(png) = data["png"].as_str() {
            use base64::{Engine, engine::general_purpose::STANDARD};
            if path
                .extension()
                .is_none_or(|s| !s.eq_ignore_ascii_case("png"))
                || png.len() > 64 << 20
            {
                return Err("Select a PNG file up to 48 MiB.".into());
            }
            let bytes = STANDARD.decode(png).map_err(|_| "Invalid snapshot.")?;
            crate::packs::validate_png(&bytes)?;
            let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing folder.")?)
                .map_err(|e| e.to_string())?;
            file.write_all(&bytes)
                .and_then(|_| file.as_file().sync_all())
                .map_err(|e| e.to_string())?;
            file.persist(path).map_err(|e| e.to_string())?;
        } else {
            if path
                .extension()
                .is_none_or(|s| !s.eq_ignore_ascii_case("json"))
            {
                return Err("Select a JSON file.".into());
            }
            check_layout(&data["layout"])?;
            atomic(
                &path,
                &serde_json::to_vec_pretty(&data["layout"]).map_err(|e| e.to_string())?,
                false,
            )?;
        }
        Ok(())
    }

    pub fn request(&mut self, path: &str, method: &str, mut data: Value) -> Result<Value> {
        match (method, path) {
            ("GET", "health") => Ok(json!({"ok":true})),
            ("GET", "examples") => examples(),
            ("GET", "packs") => Ok(self.bank.info()),
            ("POST", "packs/stage") => {
                let roots = normalize_roots(&data["roots"])?;
                if roots.is_empty()
                    || roots.len() > 64
                    || roots.iter().any(|p| !self.selected.contains(p))
                {
                    return Err("Choose each prepared folder in the native picker.".into());
                }
                let mut settings = self.store.settings()?;
                settings["packRoots"] = json!(roots);
                store::protect_roots(self.store.root(), &settings)?;
                self.bank.stage(roots)
            }
            ("POST", "packs/adopt") => self.bank.adopt(field(&data, "stageId")?, |roots| {
                self.store.set_roots(roots)
            }),
            ("GET", "migration") => self.store.preview_migration(None),
            ("POST", "migration") => {
                let id = field(&data, "profileId")?;
                let bank = Bank::load(self.store.migration_roots(id)?, self.store.root())?;
                let result = self.store.apply_migration(id)?;
                self.selected.extend(bank.roots());
                self.bank = bank;
                Ok(result)
            }
            ("POST", "files/save") => self.save_bound(&data),
            ("PUT", "recovery") => {
                // No client-supplied path or restored string is a write grant.
                data["externalPath"] = match data["token"].as_str() {
                    Some(t) => json!(
                        self.destinations
                            .get(t)
                            .ok_or("Unknown file destination.")?
                            .path
                    ),
                    None => Value::Null,
                };
                self.store.request(path, method, data)
            }
            _ => self.store.request(path, method, data),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    fn layout() -> Value {
        json!({"version":1,"name":"夜のカフェ","room":{"width":12,"depth":12,"wallHeight":4.8,"grid":0.6},"instances":[]})
    }
    #[test]
    #[ignore = "requires BLUECAFE_DOWNLOADED_PACK and BLUECAFE_DOWNLOAD_REPORT"]
    fn downloaded_pack_adopts_and_reopens() -> Result<()> {
        let d = tempdir().unwrap();
        let profile = d.path().join("profile");
        let root = PathBuf::from(std::env::var_os("BLUECAFE_DOWNLOADED_PACK").unwrap());
        let report = store::read_json(Path::new(
            &std::env::var_os("BLUECAFE_DOWNLOAD_REPORT").unwrap(),
        ))?;
        let mut app = Services::new(profile.clone())?;
        app.select_pack(root.clone())?;
        let stage = app.request("packs/stage", "POST", json!({"roots":[root]}))?;
        let source = &stage["sources"][0];
        assert_eq!(source["availableCount"], report["available"]);
        assert_eq!(source["itemCount"], report["catalogCount"]);
        let mut expected = report["unavailable"].as_array().unwrap().clone();
        for item in stage["catalog"]["items"].as_array().unwrap() {
            assert!(
                item["sourceIds"]
                    .as_array()
                    .unwrap()
                    .contains(&source["sourceId"])
            );
            if item["available"] != true {
                let index = expected.iter().position(|id| id == &item["id"]).unwrap();
                expected.swap_remove(index);
            }
        }
        assert!(expected.is_empty());
        app.request("packs/adopt", "POST", json!({"stageId":stage["stageId"]}))?;
        drop(app);
        let reopened = Services::new(profile)?;
        assert_eq!(reopened.bank.info()["fingerprint"], stage["fingerprint"]);
        Ok(())
    }

    #[test]
    fn offline_first_launch_and_restart() {
        let d = tempdir().unwrap();
        let path = d.path().join("profile");
        let mut app = Services::new(path.clone()).unwrap();
        assert!(Services::new(path.clone()).is_err());
        let first = app
            .request("startup", "GET", json!({"layout":layout()}))
            .unwrap();
        assert_eq!(examples().unwrap().as_array().unwrap().len(), 4);
        assert!(
            app.request("packs/stage", "POST", json!({"roots":[d.path()]}))
                .is_err()
        );
        assert!(
            app.request(
                "files/save",
                "POST",
                json!({"token":"forged","layout":layout()})
            )
            .is_err()
        );
        drop(app);
        assert_eq!(
            Services::new(path)
                .unwrap()
                .request("startup", "GET", json!({"layout":layout()}))
                .unwrap(),
            first
        );
    }
    #[test]
    fn changing_library_preserves_the_open_destination_and_recovery_path() -> Result<()> {
        let d = tempdir().unwrap();
        let mut app = Services::new(d.path().join("profile"))?;
        let record = app.request("cafes", "POST", json!({"layout":layout()}))?;
        let path = app.store.cafe_path(record["cafeId"].as_str().unwrap())?;
        let folder = d.path().join("new");
        let bound = app.change_library(folder.clone(), &record)?;
        assert_eq!(bound["path"], json!(path));
        let mut data =
            json!({"token":bound["token"],"layout":layout(),"documentId":guid(),"revision":1});
        data["layout"]["name"] = json!("Moved");
        app.request("recovery", "PUT", data.clone())?;
        let recovery = app.request("recovery", "GET", Value::Null)?;
        assert_eq!(recovery["externalPath"], bound["path"]);
        app.save_bound(&data)?;
        assert_eq!(store::read_json(&path)?["layout"], data["layout"]);
        assert_eq!(app.store.cafes_root()?, folder);
        assert_eq!(fs::read_dir(folder).unwrap().count(), 0);
        Ok(())
    }

    #[test]
    fn invalid_snapshot_cannot_replace_an_existing_png() -> Result<()> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let d = tempdir().unwrap();
        let app = Services::new(d.path().join("profile"))?;
        let path = d.path().join("snapshot.png");
        let png = include_bytes!("../icons/32x32.png");
        app.export_file(path.clone(), &json!({"png":STANDARD.encode(png)}))?;
        let truncated = json!({"png":STANDARD.encode(&png[..png.len()-1])});
        assert!(app.export_file(path.clone(), &truncated).is_err());
        assert_eq!(fs::read(&path).unwrap(), png);
        Ok(())
    }

    #[test]
    fn open_retains_identity_import_and_export_do_not_rebind() {
        let d = tempdir().unwrap();
        let mut app = Services::new(d.path().join("profile")).unwrap();
        let path = d.path().join("旧.json");
        let id = guid();
        fs::write(
            &path,
            json!({"version":1,"cafeId":id,"name":"old","layout":layout()}).to_string(),
        )
        .unwrap();
        assert!(app.open_file(path.clone(), false).unwrap()["token"].is_null());
        let token = app.open_file(path.clone(), true).unwrap()["token"].clone();
        let mut data = json!({"token":token,"layout":layout()});
        data["layout"]["name"] = json!("New");
        app.export_file(d.path().join("copy.json"), &data).unwrap();
        assert_eq!(store::read_json(&path).unwrap()["name"], "old");
        assert_eq!(app.save_bound(&data).unwrap()["cafeId"], id);
        assert_eq!(store::read_json(&path).unwrap()["layout"], data["layout"]);
        fs::write(&path, b"external change").unwrap();
        assert!(app.save_bound(&data).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"external change");
        app.select_pack(d.path().to_owned()).unwrap();
        assert!(
            app.export_file(d.path().join("catalog.json"), &data)
                .is_err()
        );
    }
}
