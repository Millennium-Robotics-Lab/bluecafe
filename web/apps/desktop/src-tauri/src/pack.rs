//! Read-only transport for verified, catalogued files. No paths from the
//! WebView are opened until they have matched a mounted resource.
use percent_encoding::percent_decode_str;
use serde::de::{DeserializeSeed, Error, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fmt,
    fs::File,
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

const PREFIX: &str = "Assets/BlueCafe/Content/";
pub(crate) const MAX_FILE: u64 = 64 * 1024 * 1024;
pub(crate) const MAX_ANIMATION: u64 = 8 * 1024 * 1024;

pub(crate) fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// serde_json::Value normally accepts duplicate fields, retaining the last
/// occurrence. Check the decoded keys instead, including escaped names.
pub fn strict_json(bytes: &[u8]) -> Result<Value, String> {
    struct Level(u8);
    impl<'de> DeserializeSeed<'de> for Level {
        type Value = Value;
        fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
            if self.0 > 64 {
                return Err(D::Error::custom("JSON nesting exceeds 64 levels"));
            }
            d.deserialize_any(self)
        }
    }
    impl<'de> Visitor<'de> for Level {
        type Value = Value;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("valid JSON")
        }
        fn visit_unit<E>(self) -> Result<Value, E> {
            Ok(Value::Null)
        }
        fn visit_bool<E>(self, v: bool) -> Result<Value, E> {
            Ok(v.into())
        }
        fn visit_i64<E>(self, v: i64) -> Result<Value, E> {
            Ok(v.into())
        }
        fn visit_u64<E>(self, v: u64) -> Result<Value, E> {
            Ok(v.into())
        }
        fn visit_f64<E: Error>(self, v: f64) -> Result<Value, E> {
            if !v.is_finite() {
                return Err(E::custom("Nonfinite number"));
            }
            Ok(v.into())
        }
        fn visit_str<E>(self, v: &str) -> Result<Value, E> {
            Ok(v.into())
        }
        fn visit_map<A: MapAccess<'de>>(self, mut input: A) -> Result<Value, A::Error> {
            let mut map = Map::new();
            while let Some(key) = input.next_key::<String>()? {
                if map.contains_key(&key) {
                    return Err(A::Error::custom(format!("Duplicate JSON member: {key}")));
                }
                map.insert(key, input.next_value_seed(Level(self.0 + 1))?);
            }
            Ok(Value::Object(map))
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut input: A) -> Result<Value, A::Error> {
            let mut array = vec![];
            while let Some(v) = input.next_element_seed(Level(self.0 + 1))? {
                array.push(v);
            }
            Ok(Value::Array(array))
        }
    }
    let mut de = serde_json::Deserializer::from_slice(bytes);
    let result = Level(0).deserialize(&mut de).map_err(|e| e.to_string())?;
    de.end().map_err(|e| e.to_string())?;
    if !result.is_object() {
        return Err("Expected a JSON object.".into());
    }
    Ok(result)
}

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "Invalid prepared pack or resource",
    )
}

pub(crate) fn relative(raw: &str) -> io::Result<&str> {
    let p = raw.strip_prefix(PREFIX).unwrap_or(raw);
    if p.trim().is_empty()
        || p.contains(['\\', ':', '\0'])
        || p.split('/').any(|s| s.is_empty() || s == "." || s == "..")
    {
        return Err(invalid());
    }
    Ok(p)
}

pub(crate) fn reject_links(path: &Path) -> Result<(), String> {
    for part in path.ancestors() {
        let meta = match part.symlink_metadata() {
            Ok(m) => m,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format!("Cannot inspect {}: {e}", part.display())),
        };
        #[cfg(windows)]
        let reparse = {
            use std::os::windows::fs::MetadataExt;
            meta.file_attributes() & 0x400 != 0
        };
        #[cfg(not(windows))]
        let reparse = false;
        if meta.is_symlink() || reparse {
            return Err(format!("Rejected symbolic link: {}", part.display()));
        }
    }
    Ok(())
}

// Open each component relative to an already opened directory. A path that
// becomes a symlink between verification and serving cannot escape the root.
#[cfg(unix)]
pub(crate) fn open_readonly(path: &Path) -> io::Result<File> {
    use rustix::fs::{Mode, OFlags, open, openat};
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
    let mut fd = open("/", flags | OFlags::DIRECTORY, Mode::empty())?;
    let mut components = path.components().peekable();
    if components.next() != Some(Component::RootDir) {
        return Err(invalid());
    }
    while let Some(component) = components.next() {
        let Component::Normal(name) = component else {
            return Err(invalid());
        };
        let mode = if components.peek().is_some() {
            flags | OFlags::DIRECTORY
        } else {
            flags
        };
        fd = openat(fd, name, mode, Mode::empty())?;
    }
    Ok(fd.into())
}

#[cfg(not(unix))]
pub(crate) fn open_readonly(path: &Path) -> io::Result<File> {
    reject_links(path).map_err(io::Error::other)?;
    File::open(path)
}

pub(crate) fn read(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let file = open_readonly(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > limit {
        return Err(invalid());
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(invalid());
    }
    Ok(bytes)
}

pub(crate) struct Pack {
    pub root: PathBuf,
    pub source_id: String,
    pub files: HashMap<String, String>,
}

impl Pack {
    pub fn new(root: PathBuf) -> Result<Self, String> {
        if !root.is_absolute() || root.components().any(|s| s == Component::ParentDir) {
            return Err("Choose an absolute prepared pack folder without parent traversal.".into());
        }
        let identity = root.to_str().ok_or("Pack path must be valid Unicode.")?;
        #[cfg(windows)]
        let identity = identity.to_uppercase();
        let source_id = digest(identity);
        Ok(Self {
            root,
            source_id,
            files: HashMap::new(),
        })
    }

    pub fn resource(&self, path: &str) -> io::Result<Vec<u8>> {
        let key = relative(path)?;
        let expected = self.files.get(key).ok_or_else(invalid)?;
        let bytes = read(&self.root.join(key), MAX_FILE)?;
        if &digest(&bytes) != expected {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Source changed. Verify the pack again.",
            ));
        }
        Ok(bytes)
    }
}

/// Format shared by the native URL and the Windows HTTP scheme mapping.
pub fn decode_path(path: &str) -> io::Result<(&str, String)> {
    let (source, key) = path
        .strip_prefix('/')
        .and_then(|p| p.split_once('/'))
        .ok_or_else(invalid)?;
    if source.len() != 64 || !source.bytes().all(|n| n.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    let key = percent_decode_str(key)
        .decode_utf8()
        .map_err(|_| invalid())?;
    let path = relative(&key)?;
    if !path.ends_with(".png") && !path.ends_with(".json") {
        return Err(invalid());
    }
    Ok((source, path.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_duplicate_members_invalid_numbers_and_excess_nesting() {
        for invalid in [
            r#"{"x":1,"\u0078":1}"#,
            r#"{"x":{"a":1,"a":2}}"#,
            r#"{"x":1e9999}"#,
            r#"{} {}"#,
        ] {
            assert!(strict_json(invalid.as_bytes()).is_err());
        }
        assert!(
            strict_json(format!("{}{}{}", r#"{"a":"#.repeat(67), 0, "}".repeat(67)).as_bytes())
                .is_err()
        );
    }

    #[test]
    fn paths_are_checked_after_url_decoding() {
        for p in [
            "../a.png",
            "Images//a.png",
            "%2e%2e%2fa.png",
            "%2fetc/a.png",
            "D%3A/a.png",
            "Images%5ca.png",
            "a%00.png",
            "%ff.png",
            "notes.txt",
        ] {
            assert!(
                decode_path(&format!("/{}/{p}", "a".repeat(64))).is_err(),
                "{p}"
            );
        }
        assert!(decode_path("/unknown/catalog.json").is_err());
        assert_eq!(
            decode_path(&format!("/{}/a%20b.mesh.json", "b".repeat(64)))
                .unwrap()
                .1,
            "a b.mesh.json"
        );
    }
}
