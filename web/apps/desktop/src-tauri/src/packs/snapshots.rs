//! Snapshot the original catalog and per-role hashes only, never game files.
//! A restored source is metadata-only and cannot satisfy a resource read.
use super::{Library, Result, Source, formats};
use crate::pack::{MAX_FILE, read, reject_links, strict_json};
use serde_json::{Value, json};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

impl Source {
    fn snapshot_path(&self, data: &Path) -> PathBuf {
        data.join("pack-snapshots")
            .join(format!("{}.json", self.pack.source_id))
    }
    fn serialize(&self, raw: &str) -> Result<Vec<u8>> {
        serde_json::to_vec(&json!({
            "version":1,"sourceId":self.pack.source_id,"fingerprint":self.info["fingerprint"],
            "catalogJson":raw,"paths":self.hashes.keys().collect::<Vec<_>>(),"hashes":self.hashes.values().collect::<Vec<_>>()
        })).map_err(|e|e.to_string())
    }
    pub(super) fn restore(&mut self, data: &Path) -> Result<()> {
        let path = self.snapshot_path(data);
        reject_links(&path)?;
        let Some(bytes) = prior(&path).map_err(|e| e.to_string())? else {
            return Ok(());
        };
        let saved = strict_json(&bytes)?;
        let paths = saved["paths"].as_array().ok_or("Missing paths.")?;
        let hashes = saved["hashes"].as_array().ok_or("Missing hashes.")?;
        if saved["version"] != 1
            || saved["sourceId"] != self.pack.source_id
            || paths.len() != hashes.len()
            || !saved["fingerprint"].is_string()
        {
            return Err("Invalid retained catalog identity.".into());
        }
        let (mut catalog, _) = formats::catalog(
            saved["catalogJson"]
                .as_str()
                .ok_or("Missing catalog.")?
                .as_bytes(),
        )?;
        for item in catalog["items"].as_array_mut().unwrap() {
            item["available"] = Value::Bool(false);
            item["thumbnailAvailable"] = Value::Bool(false);
            item.as_object_mut().unwrap().remove("animationPath");
            item["animationStatus"] = json!("unavailable");
            item["animationReason"] = self.info["error"].clone();
            item["diagnostics"] = json!([self.info["error"]]);
        }
        for (key, hash) in paths.iter().zip(hashes) {
            self.hashes.insert(
                key.as_str().ok_or("Invalid snapshot path.")?.into(),
                hash.as_str().ok_or("Invalid snapshot hash.")?.into(),
            );
        }
        self.catalog = catalog;
        self.info["fingerprint"] = saved["fingerprint"].clone();
        Ok(())
    }
}

fn prior(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match read(path, MAX_FILE * 3) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        result => result.map(Some),
    }
}
fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path.parent().unwrap();
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

impl Library {
    pub(super) fn commit(
        &self,
        data: &Path,
        persist: impl FnOnce(Vec<String>) -> Result<()>,
    ) -> Result<()> {
        let mut changed = vec![];
        let result = (|| -> Result<()> {
            for source in &self.sources {
                let Some(raw) = &source.raw else { continue };
                let path = source.snapshot_path(data);
                reject_links(&path)?;
                let before =
                    prior(&path).map_err(|e| format!("Cannot read retained catalog: {e}"))?;
                let bytes = source.serialize(raw)?;
                if before.as_ref() != Some(&bytes) {
                    replace(&path, &bytes)
                        .map_err(|e| format!("Cannot retain pack metadata: {e}"))?;
                    changed.push((path, before));
                }
            }
            persist(self.roots())
        })();
        if let Err(mut error) = result {
            for (path, before) in changed {
                let rollback = match before {
                    Some(bytes) => replace(&path, &bytes),
                    None => fs::remove_file(path),
                };
                if let Err(e) = rollback {
                    error.push_str(&format!(" Could not restore previous catalog: {e}"));
                }
            }
            return Err(error);
        }
        Ok(())
    }
}
