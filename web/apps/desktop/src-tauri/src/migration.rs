//! Unity and browser profiles stay read-only. A preview authorizes one specific
//! copy. Rebuild it before committing to detect changes on either side.
use crate::{
    pack::digest,
    store::{
        PREVIOUS, RECOVERY, Result, Store, atomic, check_path, exists, guid, library_path,
        normalize_roots, protect_roots, read_bytes, read_json, read_recovery, read_settings,
        scan_library, valid_id,
    },
};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
};

const PENDING: &str = "migration-pending.json";
const BACKUPS: &str = "migration-backups";

pub(crate) struct Preview {
    source: PathBuf,
    label: String,
    fingerprint: String,
}

struct Plan {
    summary: Value,
    settings: Value,
    copies: Vec<(String, Value)>,
}

fn profiles() -> Vec<(String, PathBuf)> {
    let mut results = Vec::new();
    let Some(home) = env::home_dir() else {
        return results;
    };
    let web = env::var_os("XDG_DATA_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".local/share"));
    let mut candidates = vec![("Web", web.join("bluecafe-web"))];
    #[cfg(target_os = "linux")]
    {
        let config = env::var_os("XDG_CONFIG_HOME")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"));
        candidates.push(("Unity", config.join("unity3d/BlueCafe/BlueCafe")));
    }
    #[cfg(target_os = "macos")]
    {
        candidates.push((
            "Unity",
            home.join("Library/Application Support/BlueCafe/BlueCafe"),
        ));
        candidates.push((
            "Unity",
            home.join("Library/Application Support/com.BlueCafe.BlueCafe"),
        ));
    }
    #[cfg(windows)]
    candidates.push(("Unity", home.join("AppData/LocalLow/BlueCafe/BlueCafe")));
    if let Some(dir) = env::var_os("BLUECAFE_DATA_DIR").filter(|s| !s.is_empty()) {
        candidates.push(("Web", PathBuf::from(dir)));
    }
    for (label, path) in candidates {
        if !results.iter().any(|(_, p)| p == &path) && path.try_exists().unwrap_or(true) {
            results.push((label.to_string(), path));
        }
    }
    results.reverse();
    results
}

fn profile_key(root: &Path) -> String {
    digest(root.to_string_lossy().as_bytes())
}

fn destination(store: &Store, file: &str) -> Result<PathBuf> {
    if matches!(file, RECOVERY | PREVIOUS) {
        return Ok(store.root().join(file));
    }
    store.cafe_path(
        file.strip_suffix(".json")
            .ok_or("Invalid migration file.")?,
    )
}

impl Plan {
    fn should_commit(&self) -> bool {
        !self.copies.is_empty() || self.summary["completed"] != true
    }
    fn fingerprint(&self) -> String {
        digest(json!([self.summary, self.settings, self.copies]).to_string())
    }

    fn build(store: &Store, source: &Path, label: &str) -> Result<Self> {
        check_path(source)?;
        let mut settings = store.settings()?;
        let key = profile_key(source);
        let completed = settings["migrations"][&key].is_string();
        let legacy = read_settings(source)?;
        let mut folder = library_path(source, &legacy);
        let custom = legacy["cafeStoragePath"] != "";
        // A manual picker can also point directly at a library without settings.
        if !custom && !exists(&source.join("settings.json"))? && !exists(&folder)? {
            folder = source.to_owned();
        }
        let target = store.cafes_root()?;
        if source == store.root() || folder == target || folder == store.root() || source == target
        {
            return Err("Choose a source separate from the desktop library.".into());
        }
        if !exists(&folder)? && (custom || !exists(source)?) {
            return Err(format!("Cannot access cafe folder: {}", folder.display()));
        }
        let (records, mut issues) = scan_library(&folder)?;
        let (current, mut target_issues) = scan_library(&target)?;
        issues.append(&mut target_issues);
        let mut names: HashSet<_> = current
            .iter()
            .map(|v| v["name"].as_str().unwrap().to_uppercase())
            .collect();
        let mut compatible = HashSet::new();
        let mut copies = vec![];
        let mut cafes = vec![];
        let mut skipped = 0;
        for cafe in records {
            let id = cafe["cafeId"].as_str().unwrap();
            let title = cafe["name"].as_str().unwrap();
            if let Some(found) = current.iter().find(|v| v["cafeId"] == id) {
                if found == &cafe {
                    compatible.insert(id.to_string());
                } else {
                    issues.push(format!(
                        "{title}: saved identity {id} already has different content."
                    ));
                }
                skipped += 1;
            } else if exists(&store.cafe_path(id)?)? || !names.insert(title.to_uppercase()) {
                issues.push(format!(
                    "{title}: name or file already in use. Skipped {id}."
                ));
                skipped += 1;
            } else {
                compatible.insert(id.to_string());
                copies.push((format!("{id}.json"), cafe.clone()));
                cafes.push(cafe);
            }
        }
        for field in ["emptyCafeId", "defaultCafeId"] {
            let id = legacy[field].as_str().unwrap();
            if compatible.contains(id) {
                settings[field] = json!(id);
            } else if !id.is_empty() {
                issues.push(format!(
                    "Cannot restore {field}. Cafe {id} is missing or conflicts."
                ));
            }
        }
        let mut roots = normalize_roots(&settings["packRoots"])?;
        roots.extend(normalize_roots(&legacy["packRoots"])?);
        let roots = normalize_roots(&json!(roots))?;
        settings["packRoots"] = json!(roots);
        settings["packRoot"] = json!(roots.first().cloned().unwrap_or_default());
        protect_roots(store.root(), &settings)?;
        let mut recoveries = vec![];
        for file in [RECOVERY, PREVIOUS] {
            let path = source.join(file);
            if !exists(&path)? {
                continue;
            }
            match read_recovery(&path) {
                Ok(mut record) => {
                    if let Some(id) = record["cafeId"].as_str()
                        && !id.is_empty()
                        && !compatible.contains(id)
                    {
                        issues.push(format!(
                            "Recovery is an unsaved copy. No matching cafe {id}."
                        ));
                        record["cafeId"] = Value::Null;
                    }
                    recoveries.push(record);
                }
                Err(err) => issues.push(format!("{}: {err}", path.display())),
            }
        }
        if !recoveries.is_empty() {
            let latest = store.root().join(RECOVERY);
            let previous = store.root().join(PREVIOUS);
            if exists(&latest)? || exists(&previous)? {
                if read_recovery(&latest).ok().as_ref() != recoveries.first() {
                    issues.push(
                        "Resolve the desktop recovery before migrating another recovery.".into(),
                    );
                }
                recoveries.clear();
            } else {
                for (file, work) in [RECOVERY, PREVIOUS].iter().zip(&recoveries) {
                    copies.push((file.to_string(), work.clone()));
                }
            }
        }
        let summary = json!({
            "label":label, "root":source, "cafeStoragePath":folder,
            "packRoots":legacy["packRoots"], "defaultCafeId":legacy["defaultCafeId"],
            "emptyCafeId":legacy["emptyCafeId"], "cafes":cafes, "skipped":skipped,
            "issues":issues, "recovery":recoveries.first(), "previousRecovery":recoveries.get(1),
            "completed":completed
        });
        Ok(Self {
            summary,
            settings,
            copies,
        })
    }
}

impl Store {
    pub fn preview_migration(&mut self, manual: Option<PathBuf>) -> Result<Value> {
        self.previews.clear();
        let candidates = match manual {
            Some(root) => vec![("Selected folder".to_string(), root)],
            None => profiles(),
        };
        let mut summaries = vec![];
        for (label, source) in candidates {
            let profile_id = guid();
            match Plan::build(self, &source, &label) {
                Ok(plan) => {
                    self.previews.insert(
                        profile_id.clone(),
                        Preview {
                            fingerprint: plan.fingerprint(),
                            source,
                            label,
                        },
                    );
                    let mut summary = plan.summary;
                    summary["profileId"] = json!(profile_id);
                    summaries.push(summary);
                }
                Err(error) => summaries.push(json!({
                    "profileId":profile_id, "root":source, "label":label, "blocked":true,
                    "packRoots":[], "defaultCafeId":"", "emptyCafeId":"", "cafes":[],
                    "skipped":0, "issues":[error], "recovery":null, "completed":false
                })),
            }
        }
        Ok(Value::Array(summaries))
    }

    fn recheck_migration(&self, profile_id: &str) -> Result<Plan> {
        let preview = self
            .previews
            .get(profile_id)
            .ok_or("Preview this profile again.")?;
        let plan = Plan::build(self, &preview.source, &preview.label)?;
        if preview.fingerprint != plan.fingerprint() {
            return Err(
                "Migration source or destination changed. Review the profile again.".into(),
            );
        }
        Ok(plan)
    }

    /// Verify the merged pack set before publishing the new library.
    pub fn migration_roots(&self, profile_id: &str) -> Result<Vec<String>> {
        let plan = self.recheck_migration(profile_id)?;
        if plan.should_commit() {
            normalize_roots(&plan.settings["packRoots"])
        } else {
            normalize_roots(&self.settings()?["packRoots"])
        }
    }

    pub fn apply_migration(&mut self, profile_id: &str) -> Result<Value> {
        let mut plan = self.recheck_migration(profile_id)?;
        let key = profile_key(&self.previews.remove(profile_id).unwrap().source);
        let copied = plan.summary["cafes"].as_array().unwrap().len();
        if plan.should_commit() {
            let txn = guid();
            let backup = self.root().join(BACKUPS).join(&txn);
            if plan
                .settings
                .get("migrations")
                .is_some_and(|v| !v.is_object())
            {
                return Err("Invalid migration history.".into());
            }
            plan.settings["migrations"][&key] = json!(txn);
            let before = self.settings()?;
            atomic(
                &backup.join("settings.json"),
                before.to_string().as_bytes(),
                true,
            )?;
            let mut files = vec![];
            for (file, record) in &plan.copies {
                if exists(&destination(self, file)?)? {
                    return Err("Migration destination changed. Preview again.".into());
                }
                atomic(&backup.join(file), record.to_string().as_bytes(), true)?;
                files.push(file);
            }
            // The durable marker precedes all live writes. Settings publish
            // the commit last. An interrupted copy is rolled back at startup.
            let marker = self.root().join(PENDING);
            let journal = json!({"profile":key, "transaction":txn, "files":files});
            atomic(&marker, journal.to_string().as_bytes(), true)?;
            let commit = || -> Result<()> {
                for (file, record) in &plan.copies {
                    atomic(
                        &destination(self, file)?,
                        record.to_string().as_bytes(),
                        true,
                    )?;
                }
                self.save_settings(&plan.settings)
            };
            if let Err(error) = commit() {
                self.recover_migration()
                    .map_err(|e| format!("{error}. Rollback failed: {e}"))?;
                return Err(error);
            }
            // If cleanup fails, the commit id makes recovery a no-op on restart.
            let _ = fs::remove_file(marker);
        }
        Ok(
            json!({"copied":copied, "skipped":plan.summary["skipped"], "issues":plan.summary["issues"],
                  "packRoots":self.settings()?["packRoots"]}),
        )
    }

    pub(crate) fn recover_migration(&self) -> Result<()> {
        let marker = self.root().join(PENDING);
        if !exists(&marker)? {
            return Ok(());
        }
        let journal = read_json(&marker)?;
        let txn = journal["transaction"]
            .as_str()
            .filter(|s| valid_id(s))
            .ok_or("Invalid migration transaction.")?;
        let key = journal["profile"]
            .as_str()
            .ok_or("Invalid migration profile.")?;
        let settings = self.settings()?;
        if settings["migrations"][key] != txn {
            let backup = self.root().join(BACKUPS).join(txn);
            if read_json(&backup.join("settings.json"))? != settings {
                return Err("The library settings changed during migration. Check the backup before resuming.".into());
            }
            for item in journal["files"]
                .as_array()
                .ok_or("Invalid migration journal.")?
            {
                let file = item.as_str().ok_or("Invalid migration file.")?;
                let path = destination(self, file)?;
                // Never remove work edited by another process after the copy.
                if exists(&path)? && read_bytes(&path)? == read_bytes(&backup.join(file))? {
                    fs::remove_file(path).map_err(|e| e.to_string())?;
                }
            }
        }
        fs::remove_file(marker).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::read_cafe;
    use tempfile::TempDir;

    fn fixture() -> (TempDir, Store, Store) {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let old = Store::new(root.join("Unity")).unwrap();
        let new = Store::new(root.join("Tauri")).unwrap();
        (temp, old, new)
    }
    fn example(name: &str) -> Value {
        json!({"name":name,"version":2,"room":{"grid":0.6,"width":12,"depth":12,
            "wallHeight":4.8,"centerX":0,"centerZ":0},
            "instances":[{"instanceId":"unchanged","furnitureId":"101",
                "position":{"x":-6,"y":1.2,"z":1.5},"quarterTurns":0,
                "wallId":"left","wallAlong":7.5,"wallGridPhase":0.3,"legacyWallFootprint":false}],
            "areas":[{"id":"a","name":"Area","flooringId":"1","wallpaperId":"2",
                "vertices":[{"x":0,"y":0,"z":0},{"x":1,"y":0,"z":0},{"x":0,"y":0,"z":1}]}],
            "openings":[{"id":"door","wallId":"back","along":2,"width":1.5,"bottom":0,"height":2}]})
    }

    fn preview(store: &mut Store, source: &Path) -> Result<Value> {
        let results = store.preview_migration(Some(source.to_owned()))?;
        Ok(results[0].clone())
    }
    fn apply(store: &mut Store, summary: &Value) -> Result<Value> {
        store.apply_migration(summary["profileId"].as_str().unwrap())
    }

    #[test]
    fn merged_roots_preserve_order_and_cannot_exceed_the_pack_limit() -> Result<()> {
        let (_temp, mut old, mut new) = fixture();
        let roots: Vec<_> = (0..65)
            .map(|i| old.root().join(i.to_string()).to_string_lossy().to_string())
            .collect();
        old.set_roots(roots[1..].to_vec())?;
        new.set_roots(roots[..2].to_vec())?;
        let rejected = preview(&mut new, old.root())?;
        assert_eq!(rejected["blocked"], true);
        assert!(apply(&mut new, &rejected).is_err());
        assert_eq!(new.settings()?["packRoots"], json!(&roots[..2]));
        old.set_roots(roots[1..64].to_vec())?;
        let plan = preview(&mut new, old.root())?;
        assert_eq!(
            new.migration_roots(plan["profileId"].as_str().unwrap())?,
            roots[..64]
        );
        apply(&mut new, &plan)?;
        assert_eq!(new.settings()?["packRoots"], json!(&roots[..64]));
        new.set_roots(vec![])?;
        let plan = preview(&mut new, old.root())?;
        assert!(
            new.migration_roots(plan["profileId"].as_str().unwrap())?
                .is_empty()
        );
        assert_eq!(apply(&mut new, &plan)?["packRoots"], json!([]));
        Ok(())
    }

    #[test]
    fn custom_library_and_recovery_migrate_once_with_settings_and_stable_ids() -> Result<()> {
        let (_temp, mut old, mut new) = fixture();
        old.set_library(old.root().with_file_name("別の保存先"))?;
        let record = old.request("cafes", "POST", json!({"layout":example("Demo")}))?;
        let id = record["cafeId"].as_str().unwrap();
        let settings = json!({"version":1,"packRoot":old.root().join("pack"),
            "defaultCafeId":id,"emptyCafeId":id,"cafeStoragePath":old.cafes_root()?});
        atomic(
            &old.root().join("settings.json"),
            settings.to_string().as_bytes(),
            false,
        )?;
        let source_hash = digest(read_bytes(&old.cafe_path(id)?)?);
        let doc = guid();
        for rev in [1, 2] {
            old.request(
                "recovery",
                "PUT",
                json!({"documentId":doc,"revision":rev,"layout":example("Unsaved"),"cafeId":id}),
            )?;
        }
        let plan = preview(&mut new, old.root())?;
        assert_eq!(plan["cafes"], json!([record]));
        assert_eq!(plan["previousRecovery"]["revision"], 1);
        assert!(!new.root().exists()); // Cancel is read-only.
        assert!(new.apply_migration("../outside").is_err());
        assert_eq!(apply(&mut new, &plan)?["copied"], 1);
        assert_eq!(
            new.settings()?["packRoots"],
            json!([old.root().join("pack")])
        );
        assert_eq!(new.settings()?["defaultCafeId"], id);
        assert_eq!(new.settings()?["emptyCafeId"], id);
        assert_eq!(new.settings()?["cafeStoragePath"], "");
        assert_eq!(read_cafe(&new.cafe_path(id)?)?, record);
        let mut again = Store::new(new.root().to_owned())?;
        let repeat = preview(&mut again, old.root())?;
        assert_eq!(repeat["completed"], true);
        assert_eq!(repeat["skipped"], 1);
        assert_eq!(apply(&mut again, &repeat)?["copied"], 0);
        assert_eq!(
            again.request("recovery", "GET", Value::Null)?["revision"],
            2
        );
        fs::write(again.root().join(RECOVERY), "{broken").unwrap();
        assert_eq!(
            again.request("recovery", "GET", Value::Null)?["revision"],
            1
        );
        assert_eq!(source_hash, digest(read_bytes(&old.cafe_path(id)?)?));
        assert_eq!(read_json(&old.root().join("settings.json"))?, settings);
        Ok(())
    }

    #[test]
    fn conflicts_and_malformed_records_are_reported_and_stale_previews_fail() -> Result<()> {
        let (_temp, mut old, mut new) = fixture();
        let x = old.request("cafes", "POST", json!({"layout":example("First")}))?;
        old.request("cafes", "POST", json!({"layout":example("Second")}))?;
        new.request("cafes", "POST", json!({"layout":example("SECOND")}))?;
        let invalid = old.cafe_path(&guid())?;
        fs::write(&invalid, "{incomplete").unwrap();
        let plan = preview(&mut new, old.root())?;
        assert_eq!(plan["issues"].as_array().unwrap().len(), 2);
        assert_eq!(plan["cafes"], json!([x]));
        let key = x["cafeId"].as_str().unwrap();
        old.request(&format!("cafes/{key}"), "PATCH", json!({"name":"Moved"}))?;
        assert!(apply(&mut new, &plan).is_err());
        assert!(!new.cafe_path(key)?.exists());
        let plan = preview(&mut new, old.root())?;
        assert_eq!(apply(&mut new, &plan)?["copied"], 1);
        new.request(&format!("cafes/{key}"), "PATCH", json!({"name":"Local"}))?;
        let again = preview(&mut new, old.root())?;
        assert_eq!(again["issues"].as_array().unwrap().len(), 3);
        assert_eq!(apply(&mut new, &again)?["copied"], 0);
        assert_eq!(read_cafe(&new.cafe_path(key)?)?["name"], "Local");
        Ok(())
    }

    #[test]
    fn interrupted_migration_rolls_back_only_unchanged_copies_then_retries() -> Result<()> {
        let (_temp, mut old, new) = fixture();
        old.request("cafes", "POST", json!({"layout":example("One")}))?;
        old.request("cafes", "POST", json!({"layout":example("Two")}))?;
        let plan = Plan::build(&new, old.root(), "Unity")?;
        let txn = guid();
        let backup = new.root().join(BACKUPS).join(&txn);
        atomic(
            &backup.join("settings.json"),
            new.settings()?.to_string().as_bytes(),
            true,
        )?;
        let mut files = vec![];
        for (file, value) in &plan.copies {
            files.push(file);
            atomic(&backup.join(file), value.to_string().as_bytes(), true)?;
            atomic(
                &destination(&new, file)?,
                value.to_string().as_bytes(),
                true,
            )?;
        }
        let marker = json!({"profile":profile_key(old.root()),"transaction":txn,"files":files});
        atomic(
            &new.root().join(PENDING),
            marker.to_string().as_bytes(),
            true,
        )?;
        let changed = destination(&new, files[1])?;
        let mut edited = read_cafe(&changed)?;
        edited["layout"]["name"] = json!("Later edit");
        atomic(&changed, edited.to_string().as_bytes(), false)?;
        let mut restarted = Store::new(new.root().to_owned())?;
        assert!(!destination(&new, files[0])?.exists());
        assert_eq!(read_cafe(&changed)?, edited);
        let retry = preview(&mut restarted, old.root())?;
        assert_eq!(retry["completed"], false);
        assert_eq!(apply(&mut restarted, &retry)?["copied"], 1);
        assert_eq!(read_cafe(&changed)?, edited);
        Ok(())
    }

    #[test]
    fn failed_staging_leaves_originals_and_preferences_untouched() -> Result<()> {
        let (_temp, mut old, mut new) = fixture();
        old.request("cafes", "POST", json!({"layout":example("One")}))?;
        new.request("settings", "PATCH", json!({"migrationDeferred":true}))?;
        let plan = preview(&mut new, old.root())?;
        let before = new.settings()?;
        fs::write(new.root().join(BACKUPS), b"blocked").unwrap();
        assert!(apply(&mut new, &plan).is_err());
        assert_eq!(new.request("cafes", "GET", Value::Null)?, json!([]));
        assert_eq!(new.settings()?, before);
        assert_eq!(old.request("cafes", "GET", Value::Null)?, plan["cafes"]);
        Ok(())
    }

    #[test]
    #[ignore = "requires an explicit read-only Unity profile"]
    fn private_profile_roundtrip() -> Result<()> {
        let source = PathBuf::from(
            env::var_os("BLUECAFE_MIGRATION_FIXTURE").ok_or("Set BLUECAFE_MIGRATION_FIXTURE.")?,
        );
        let (_temp, _, mut new) = fixture();
        let plan = preview(&mut new, &source)?;
        let entries = plan["cafes"].as_array().ok_or("Missing records.")?;
        assert!(!entries.is_empty());
        assert!(plan["issues"] == json!([]));
        let fingerprint = || -> Result<String> {
            let mut hashes = vec![digest(read_bytes(&source.join("settings.json"))?)];
            for cafe in entries {
                let file = format!("{}.json", cafe["cafeId"].as_str().unwrap());
                hashes.push(digest(read_bytes(
                    &Path::new(plan["cafeStoragePath"].as_str().unwrap()).join(file),
                )?));
            }
            Ok(digest(hashes.join("\n")))
        };
        let before = fingerprint()?;
        let result = apply(&mut new, &plan)?;
        let mut again = Store::new(new.root().to_owned())?;
        // Keep private document contents and paths out of assertion failures.
        assert!(again.request("cafes", "GET", Value::Null)? == plan["cafes"]);
        assert!(again.settings()?["defaultCafeId"] == plan["defaultCafeId"]);
        assert!(again.settings()?["packRoots"] == plan["packRoots"]);
        if let Some(selected) = entries
            .iter()
            .find(|c| c["cafeId"] == plan["defaultCafeId"])
        {
            let mut starter = example("Empty room");
            starter["instances"] = json!([]);
            let opened = again.request("startup", "GET", json!({"layout":starter}))?;
            assert!(&opened == selected);
        }
        let repeat = preview(&mut again, &source)?;
        let second = apply(&mut again, &repeat)?;
        assert_eq!(second["copied"], 0);
        assert_eq!(before, fingerprint()?);
        println!(
            "Copied {}, skipped on repeat {}, original settings/records SHA-256 unchanged: {before}",
            result["copied"], second["skipped"]
        );
        Ok(())
    }
}
