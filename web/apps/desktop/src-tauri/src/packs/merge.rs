//! Compare only authored definition fields. Matching roles may use renamed
//! files, but may never silently change their bytes or geometry.
use super::{Result, Source, digest};
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Copy, Clone)]
struct Entry<'a> {
    source: &'a Source,
    item: &'a Value,
}
impl Entry<'_> {
    fn rank(&self) -> u8 {
        if self.source.info["available"] != true {
            return 0;
        }
        1 + 4 * u8::from(self.item["available"] == true)
            + 2 * u8::from(self.item["animationPath"].is_string())
            + u8::from(self.item["thumbnailAvailable"] == true)
    }
    fn content(&self, field: &Value) -> String {
        let path = field.as_str().unwrap_or_default();
        if path.is_empty() {
            return String::new();
        }
        match self.source.hashes.get(path) {
            Some(hash) if hash != "missing" => hash.to_owned(),
            _ => format!("missing:{path}"),
        }
    }
    fn compare(&self, other: &Self) -> Result<()> {
        let mut differences = vec![];
        let mut compare = |prefix: &str, a: &Value, b: &Value, keys: &[&str], files: &[&str]| {
            for key in keys {
                if !equivalent(&a[key], &b[key]) {
                    differences.push(format!("{prefix}{key}"));
                }
            }
            for key in files {
                if self.content(&a[key]) != other.content(&b[key]) {
                    differences.push(format!("{prefix}{key} SHA-256"));
                }
            }
        };
        let (a, b) = (self.item, other.item);
        compare(
            "",
            a,
            b,
            &[
                "name",
                "category",
                "theme",
                "placement",
                "sourcePrefab",
                "width",
                "depth",
                "height",
            ],
            &["modelPath", "thumbnailPath"],
        );
        compare("bounds.", &a["bounds"], &b["bounds"], &["min", "max"], &[]);
        let (left, right) = (list(&a["parts"]), list(&b["parts"]));
        for (i, (part, alt)) in left.iter().zip(right).enumerate() {
            compare(
                &format!("parts[{i}]."),
                part,
                alt,
                &["name", "position", "rotation", "scale"],
                &["modelPath", "meshJsonPath"],
            );
            for (j, (mat, other)) in list(&part["materials"])
                .iter()
                .zip(list(&alt["materials"]))
                .enumerate()
            {
                compare(
                    &format!("parts[{i}].materials[{j}]."),
                    mat,
                    other,
                    &[
                        "name",
                        "sourceShader",
                        "color",
                        "textureScale",
                        "textureOffset",
                        "transparent",
                        "cutoff",
                        "cull",
                    ],
                    &["texturePath"],
                );
            }
        }
        if left.len() != right.len() {
            differences.push("parts.length".into());
        }
        for (i, (part, alt)) in left.iter().zip(right).enumerate() {
            if (part["skinned"] == true) != (alt["skinned"] == true) {
                differences.push(format!("parts[{i}].skinned"));
            }
            if list(&part["materials"]).len() != list(&alt["materials"]).len() {
                differences.push(format!("parts[{i}].materials.length"));
            }
        }
        if !differences.is_empty() {
            return Err(conflict(
                a["id"].as_str().unwrap(),
                self.source,
                other.source,
                &differences.join(", "),
            ));
        }
        Ok(())
    }
}
fn equivalent(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(_), Value::Number(_)) => {
            a.as_f64().unwrap() as f32 == b.as_f64().unwrap() as f32
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| equivalent(x, y))
        }
        _ => a == b,
    }
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn conflict(id: &str, a: &Source, b: &Source, fields: &str) -> String {
    format!(
        "Furniture {id} differs between {} and {}: {fields}",
        a.pack.root.display(),
        b.pack.root.display()
    )
}

pub(super) fn compose(sources: &[Source]) -> Result<Value> {
    let first = sources.iter().find(|s| !s.catalog.is_null());
    let mut catalog = first.map_or_else(
        || json!({"version":1,"gridUnit":0.6}),
        |s| s.catalog.clone(),
    );
    let mut owners = Vec::<(Entry, Vec<&str>)>::new();
    let mut by_id = HashMap::<&str, usize>::new();
    let mut animations = HashMap::<&str, (&Source, &str)>::new();
    for source in sources.iter().filter(|s| !s.catalog.is_null()) {
        if !equivalent(&source.catalog["gridUnit"], &catalog["gridUnit"]) {
            return Err(format!(
                "Incompatible grid in {} and {}",
                first.unwrap().pack.root.display(),
                source.pack.root.display()
            ));
        }
        for item in source.items() {
            let id = item["id"].as_str().unwrap();
            if let Some(hash) = source.hashes.get(&format!("animation:{id}"))
                && let Some((other, prior)) = animations.insert(id, (source, hash))
                && hash != prior
            {
                return Err(conflict(id, other, source, "animation SHA-256"));
            }
            let entry = Entry { source, item };
            if let Some(&i) = by_id.get(id) {
                let (owner, provenance) = &mut owners[i];
                owner.compare(&entry)?;
                provenance.push(&source.pack.source_id);
                if entry.rank() > owner.rank() {
                    *owner = entry;
                }
            } else {
                by_id.insert(id, owners.len());
                owners.push((entry, vec![&source.pack.source_id]));
            }
        }
    }
    let mut items = Vec::with_capacity(owners.len());
    for (entry, provenance) in owners {
        let mut item = entry.item.clone();
        item["ownerSourceId"] = json!(entry.source.pack.source_id);
        item["sourceIds"] = json!(provenance);
        items.push(item);
    }
    catalog["items"] = Value::Array(items);
    let fingerprint = digest(
        sources
            .iter()
            .map(|s| {
                format!(
                    "{}:{}:{}",
                    s.pack.source_id,
                    if s.info["available"] == true {
                        "online"
                    } else {
                        "offline"
                    },
                    s.info["fingerprint"].as_str().unwrap()
                )
            })
            .collect::<Vec<_>>()
            .join("\n"),
    );
    Ok(
        json!({"catalog":catalog,"sources":sources.iter().map(|s|&s.info).collect::<Vec<_>>(),"fingerprint":fingerprint}),
    )
}
