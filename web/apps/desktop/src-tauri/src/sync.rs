//! Bundled desktop asset downloader. Only the bundled interpreter can run. The webview
//! chooses a region and confirms a native plan, never a binary, argv or output.
use crate::{
    desktop::with_services,
    pack::strict_json,
    store::{Result, check_path, guid},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{LazyLock, Mutex},
};
use tauri::Manager;

#[derive(Default)]
struct Job {
    busy: bool,
    cancelled: bool,
    child: Option<Child>,
    progress: String,
    preview: Value,
    report: Value,
}
static JOB: LazyLock<Mutex<Job>> = LazyLock::new(Mutex::default);
const CANCELLED: &str = "Cancelled. Your active folders have not changed.";
const STALE: &str = "The applied folders changed. Check for new furniture again.";
const PYTHON: &str = if cfg!(windows) {
    "python.exe"
} else {
    "bin/python"
};
const MAX_JSON: u64 = 16 << 20;

pub fn running() -> bool {
    JOB.lock().unwrap().busy
}

pub fn cancel() {
    let mut job = JOB.lock().unwrap();
    if job.busy {
        job.cancelled = true;
        if let Some(child) = &mut job.child {
            let _ = child.kill();
        }
    }
}

fn status(home: &Path) -> Value {
    let job = JOB.lock().unwrap();
    json!({
        "running":job.busy, "message":job.progress, "plan":job.preview,
        "report":job.report, "folder":home.join("packs"),
    })
}

fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 16 && id.bytes().all(|n| n.is_ascii_digit())
}

fn ids(values: &Value) -> Result<BTreeSet<String>> {
    values
        .as_array()
        .ok_or("Missing furniture IDs.")?
        .iter()
        .map(|v| {
            v.as_str()
                .filter(|id| safe_id(id))
                .map(String::from)
                .ok_or_else(|| "Invalid furniture ID in helper report.".into())
        })
        .collect()
}

fn region(value: &Value) -> Result<&str> {
    match value.as_str() {
        Some(r @ ("global" | "jp" | "global,jp")) => Ok(r),
        _ => Err("Choose Global, JP or both.".into()),
    }
}

fn selection(report: &Value, known: &BTreeSet<String>) -> Result<BTreeSet<String>> {
    let mut selected = ids(&report["newGlobal"])?;
    selected.extend(ids(&report["newJP"])?);
    selected.retain(|id| !known.contains(id));
    if selected.len() > 4096 {
        return Err("Too many IDs for one sync. Choose a single region.".into());
    }
    Ok(selected)
}

fn validated_cache(path: &Path) -> Result<()> {
    check_path(path)?;
    if path.is_dir() {
        for entry in fs::read_dir(path).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            if kind.is_dir() {
                validated_cache(&entry.path())?;
            } else if !kind.is_file() {
                return Err("Unsupported link or special file in download cache.".into());
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn free_mib(folder: &Path) -> Result<u64> {
    let info = rustix::fs::statvfs(folder).map_err(|e| e.to_string())?;
    Ok(info.f_bavail.saturating_mul(info.f_frsize) >> 20)
}

#[cfg(windows)]
fn free_mib(folder: &Path) -> Result<u64> {
    use std::{os::windows::ffi::OsStrExt, ptr::null_mut};
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path: Vec<_> = folder.as_os_str().encode_wide().chain([0]).collect();
    let mut bytes = 0;
    // SAFETY: path is NUL terminated, bytes is writable and other outputs are optional.
    if unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut bytes, null_mut(), null_mut()) } == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(bytes >> 20)
}

struct Helper {
    folder: PathBuf,
    home: PathBuf,
}

impl Helper {
    fn run(&self, message: &str, args: &[&str]) -> Result<Value> {
        let mut child = {
            let mut job = JOB.lock().unwrap();
            if job.cancelled {
                return Err(CANCELLED.into());
            }
            job.progress = message.into();
            let mut command = Command::new(self.folder.join(PYTHON));
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                // CREATE_NO_WINDOW keeps preview and verification in the editor.
                command
                    .creation_flags(0x08000000)
                    .env("USERPROFILE", &self.home)
                    .env("TEMP", &self.home)
                    .env("TMP", &self.home);
            }
            command
                .args(["-I", "-B", "-S", "-X", "utf8", "-u"])
                .arg(self.folder.join("run.py"))
                .args(args)
                .current_dir(&self.home)
                .env("HOME", &self.home)
                .env("TMPDIR", &self.home)
                .env_remove("LD_PRELOAD")
                .env_remove("LD_LIBRARY_PATH")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| format!("Cannot start the bundled helper. {e}"))?
        };
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        {
            let mut job = JOB.lock().unwrap();
            if job.cancelled {
                let _ = child.kill();
            }
            job.child = Some(child);
        }
        let mut bytes = Vec::new();
        let read = std::thread::scope(|scope| {
            scope.spawn(|| {
                // Never forward remote URLs, command lines or cookies.
                for line in BufReader::new(stderr.take(4 << 20))
                    .lines()
                    .map_while(std::result::Result::ok)
                {
                    if ["Loading ", "Loaded ", "Export "]
                        .iter()
                        .any(|prefix| line.starts_with(prefix))
                        && line.len() <= 80
                        && line
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b" /".contains(&b))
                    {
                        JOB.lock().unwrap().progress = line;
                    }
                }
            });
            let read = stdout.take(MAX_JSON + 1).read_to_end(&mut bytes);
            if read.is_err() || bytes.len() as u64 > MAX_JSON {
                cancel();
            }
            read
        });
        let mut child = JOB.lock().unwrap().child.take().unwrap();
        let success = child.wait().map_err(|e| e.to_string())?.success();
        if read.is_err() || bytes.len() as u64 > MAX_JSON {
            return Err("The helper report was too large or unreadable.".into());
        }
        if JOB.lock().unwrap().cancelled {
            return Err(CANCELLED.into());
        }
        if !success {
            return Err(format!(
                "{message} failed. Check connection, free space and missing dependencies. Retry or choose a prepared folder."
            ));
        }
        strict_json(&bytes).map_err(|_| "Invalid helper report.".into())
    }

    fn sync(
        &self,
        regions: &str,
        selected: &BTreeSet<String>,
        output: &Path,
        dry: bool,
    ) -> Result<Value> {
        if selected.is_empty() {
            return Err("Nothing to download.".into());
        }
        let list = selected.iter().cloned().collect::<Vec<_>>().join(",");
        let mut args = vec![
            "sync",
            "--regions",
            regions,
            "--out",
            output.to_str().ok_or("Invalid output folder.")?,
            "--ids",
            &list,
        ];
        if dry {
            args.push("--dry-run");
            self.run("Checking selected additions", &args)
        } else {
            args.push("--allow-missing-builtins");
            self.run("Downloading and preparing new assets", &args)
        }
    }

    fn preview(&self, regions: &str, bank: &Value) -> Result<Value> {
        let report = self.run(
            "Checking for new furniture",
            &["discover", "--regions", regions],
        )?;
        let known = bank["catalog"]["items"]
            .as_array()
            .ok_or("Missing applied catalog.")?
            .iter()
            .filter_map(|item| item["id"].as_str().map(String::from))
            .collect();
        let selected = selection(&report, &known)?;
        if !selected.is_empty() {
            let preview = self.sync(
                regions,
                &selected,
                &self.home.join("packs").join(guid()),
                true,
            )?;
            if preview["dryRun"] != true || ids(&preview["selected"])? != selected {
                return Err("Discovery changed during the preview. Check again.".into());
            }
        }
        // The CLI has no transfer byte count until extraction. Budget the
        // source cache and prepared files separately from the current library.
        let estimate = if selected.is_empty() {
            0
        } else {
            128 + 2 * selected.len()
        };
        Ok(json!({
            "id":guid(), "region":regions, "ids":selected, "fingerprint":bank["fingerprint"],
            "unavailable":ids(&report["unavailable"])?.len(),
            "estimateMiB":estimate,
        }))
    }

    fn download(&self, plan: &Value) -> Result<(tempfile::TempDir, Value)> {
        let selected = ids(&plan["ids"])?;
        let parent = self.home.join("packs");
        #[cfg(any(target_os = "linux", windows))]
        if free_mib(&parent)? < plan["estimateMiB"].as_u64().unwrap_or(0) {
            return Err("Free space is below the planning estimate. Free space and retry.".into());
        }
        let generation = tempfile::Builder::new()
            .prefix("generation-")
            .tempdir_in(parent)
            .map_err(|e| e.to_string())?;
        let output = generation.path().join("pack");
        let synced = self.sync(region(&plan["region"])?, &selected, &output, false)?;
        let added = ids(&synced["added"])?;
        let missing = ids(&synced["missingBuiltins"])?;
        if added.is_empty() || !added.is_disjoint(&missing) || &added | &missing != selected {
            return Err("Source coverage changed. Check again.".into());
        }
        check_path(&output)?;
        let result = self.run(
            "Verifying the new pack",
            &[
                "verify",
                "--pack",
                output.to_str().ok_or("Invalid output folder.")?,
            ],
        )?;
        if result["status"] != "passed"
            || result["manifestVerified"] != true
            || result["available"] != added.len()
            || ids(&result["unavailable"])? != missing
            || ids(&result["missingBuiltins"])? != missing
            || result["catalogCount"] != selected.len()
            || !result["fingerprint"].is_string()
            || result["fingerprint"] != synced["fingerprint"]
        {
            return Err(
                "The downloaded pack failed verification. Retry or choose a prepared folder."
                    .into(),
            );
        }
        Ok((
            generation,
            json!({
                "root":output,"available":result["available"], "fingerprint":result["fingerprint"],
                "animationStatuses":result["animationStatuses"],
                "unavailable":missing,
            }),
        ))
    }
}

fn operate(app: &tauri::AppHandle, helper: &Helper, data: &Value, plan: Value) -> Result<()> {
    let bank = with_services(app, |s| {
        if data["roots"] != json!(s.bank.roots()) {
            return Err(STALE.into());
        }
        let bank = s.bank.info();
        let sources = bank["sources"].as_array().ok_or("Missing source list.")?;
        if sources.len() >= 64 || sources.iter().any(|s| s["available"] != true) {
            return Err(
                "Relink missing sources and leave one free folder slot before checking.".into(),
            );
        }
        Ok(bank)
    })?;
    for dir in [helper.home.join("packs"), helper.home.join(".cache")] {
        check_path(&dir)?;
        if dir.ancestors().any(|p| p.join("catalog.json").is_file()) {
            return Err("Application storage overlaps an asset folder.".into());
        }
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    validated_cache(&helper.home.join(".cache"))?;
    match data["action"].as_str() {
        Some("preview") => {
            let next = helper.preview(region(&data["region"])?, &bank)?;
            let mut job = JOB.lock().unwrap();
            if job.cancelled {
                return Err(CANCELLED.into());
            }
            job.preview = next;
            job.progress.clear();
        }
        Some("download") => {
            if !plan["id"].is_string()
                || plan["id"] != data["planId"]
                || plan["fingerprint"] != bank["fingerprint"]
            {
                return Err(STALE.into());
            }
            let (folder, report) = helper.download(&plan)?;
            with_services(app, |s| {
                let mut job = JOB.lock().unwrap();
                if job.cancelled {
                    return Err(CANCELLED.into());
                }
                if s.bank.info()["fingerprint"] != plan["fingerprint"] {
                    return Err(STALE.into());
                }
                s.select_pack(folder.path().join("pack"))?;
                let _ = folder.keep();
                job.report = report;
                job.preview = Value::Null;
                job.progress.clear();
                Ok(())
            })?;
        }
        _ => return Err("Unknown asset operation.".into()),
    }
    Ok(())
}

// Called by the existing blocking desktop request adapter. Status and Cancel
// are independent of the worker and survive switching editor panels.
pub fn request(app: &tauri::AppHandle, data: Value) -> Result<Value> {
    let folder = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("bluecafe-helper");
    for file in ["private-test.json", "run.py", PYTHON] {
        let path = folder.join(file);
        if !path.is_file() {
            return Ok(Value::Null);
        }
        check_path(&path)?;
    }
    let home = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("downloads");
    let helper = Helper { folder, home };
    let plan = match data["action"].as_str() {
        Some("status") => return Ok(status(&helper.home)),
        Some("cancel") => {
            cancel();
            return Ok(status(&helper.home));
        }
        Some("preview" | "download") => {
            let mut job = JOB.lock().unwrap();
            if job.busy {
                return Err("An asset operation is already running.".into());
            }
            job.busy = true;
            job.cancelled = false;
            job.progress = "Checking applied sources".into();
            if data["action"] == "preview" {
                job.preview = Value::Null;
                job.report = Value::Null;
            }
            job.preview.clone()
        }
        _ => return Err("Unknown asset operation.".into()),
    };
    let result = operate(app, &helper, &data, plan);
    {
        let mut job = JOB.lock().unwrap();
        job.busy = false;
        if let Err(e) = result {
            job.progress = e;
        }
    }
    Ok(status(&helper.home))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_numeric_ids_and_fixed_regions() {
        for bad in [
            json!(["--out"]),
            json!(["7,3"]),
            json!([12]),
            json!([""]),
            json!([null]),
        ] {
            assert!(ids(&bad).is_err());
        }
        assert!(region(&json!("jp --in-place")).is_err());
        assert_eq!(region(&json!("global,jp")).unwrap(), "global,jp");
    }

    #[test]
    fn includes_builtin_background_unless_already_applied() {
        let report = json!({"newGlobal":["3","7","8"], "newJP":["8","9","11"]});
        let fresh = selection(&report, &BTreeSet::new()).unwrap();
        assert!(fresh.contains("3"));
        assert_eq!(fresh.len(), 5);
        let items = selection(
            &report,
            &BTreeSet::from(["3".into(), "7".into(), "9".into()]),
        )
        .unwrap();
        assert_eq!(items, BTreeSet::from(["8".into(), "11".into()]));
    }

    #[cfg(unix)]
    #[test]
    fn cache_links_are_refused_before_execution() {
        let cache = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(".", cache.path().join("alias")).unwrap();
        assert!(validated_cache(cache.path()).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn offline_helper_previews_verifies_rejects_stale_bytes_and_cancels() {
        use std::{
            os::unix::fs::PermissionsExt,
            time::{Duration, Instant},
        };
        let temp = tempfile::tempdir().unwrap();
        let helper = Helper {
            folder: temp.path().join("helper"),
            home: temp.path().join("storage"),
        };
        fs::create_dir_all(helper.folder.join("bin")).unwrap();
        fs::create_dir_all(helper.home.join("packs")).unwrap();
        let binary = helper.folder.join("bin/python");
        fs::write(&binary, r#"#!/bin/sh
set -eu
shift 7
case "$1" in
discover)
  printf '%s\n' '{"newGlobal":["3","7","9"],"newJP":[],"unavailable":["77"]}' ;;
sync)
  test "$2" = --regions && test "$3" = global && test "$4" = --out && test "$6" = --ids && test "$7" = 3,9 || exit 1
  if test "$8" = --dry-run; then
    echo '{"selected":["3","9"],"dryRun":true}'
  else
    test "$8" = --allow-missing-builtins || exit 1
    mkdir "$5"
    echo '{"added":["3","9"],"missingBuiltins":[],"fingerprint":"one"}'
  fi ;;
verify)
  test "$2" = --pack && test -d "$3" || exit 1
  digest=one
  if test -f change; then digest=two; fi
  printf '{"status":"passed","manifestVerified":true,"available":2,"unavailable":[],"missingBuiltins":[],"catalogCount":2,"fingerprint":"%s"}\n' "$digest" ;;
wait)
  echo 'Loading 1 bundles' >&2
  exec sleep 30 ;;
*) exit 1 ;;
esac
"#).unwrap();
        fs::set_permissions(binary, fs::Permissions::from_mode(0o700)).unwrap();
        JOB.lock().unwrap().busy = true;
        let bank = json!({"fingerprint":"local","catalog":{"items":[{"id":"7"}]}});
        let plan = helper.preview("global", &bank).unwrap();
        assert_eq!(plan["ids"], json!(["3", "9"]));
        let (folder, report) = helper.download(&plan).unwrap();
        assert_eq!(report["fingerprint"], "one");
        assert!(folder.path().join("pack").is_dir());
        fs::write(helper.home.join("change"), b"").unwrap();
        assert!(helper.download(&plan).is_err());
        assert_eq!(fs::read_dir(helper.home.join("packs")).unwrap().count(), 1);
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| helper.run("Starting", &["wait"]));
            let start = Instant::now();
            while JOB.lock().unwrap().progress != "Loading 1 bundles"
                && start.elapsed() < Duration::from_secs(3)
            {
                std::thread::sleep(Duration::from_millis(5));
            }
            cancel();
            assert_eq!(worker.join().unwrap().unwrap_err(), CANCELLED);
        });
        *JOB.lock().unwrap() = Job::default();
    }
}
