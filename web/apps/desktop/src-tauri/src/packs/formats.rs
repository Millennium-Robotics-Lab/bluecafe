//! Schema and byte checks parallel web/packages/pack/src/formats.ts.
//! Keep unknown catalog metadata for provenance, but require exact sidecars.
use crate::pack::{relative, strict_json};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    io::Cursor,
};

type Result<T> = std::result::Result<T, String>;

fn ensure(ok: bool, message: &str) -> Result<()> {
    if ok { Ok(()) } else { Err(message.to_owned()) }
}

fn fields(value: &Value, allowed: &[&str]) -> Result<()> {
    let map = value.as_object().ok_or("Expected an object.")?;
    if let Some(key) = map.keys().find(|k| !allowed.contains(&k.as_str())) {
        return Err(format!("Unknown animation field: {key}"));
    }
    Ok(())
}
fn array(v: &Value) -> Result<&[Value]> {
    v.as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| "Expected an array.".into())
}
fn optional_array<'a>(v: &'a Value, key: &str) -> Result<&'a [Value]> {
    v.get(key).map_or(Ok(&[]), array)
}
fn text(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Expected nonblank text.".into())
}
fn optional_text(v: &Value, keys: &[&str]) -> Result<()> {
    for key in keys {
        if v.get(key).is_some_and(|s| !s.is_string()) {
            return Err(format!("Invalid text field {key}."));
        }
    }
    Ok(())
}
fn number(v: &Value) -> Result<f64> {
    v.as_f64()
        .filter(|n| (*n as f32).is_finite())
        .ok_or_else(|| "Expected a finite float.".into())
}
fn positive(v: &Value) -> Result<()> {
    ensure(number(v)? as f32 > 0., "Expected a positive float.")
}
fn integer(v: &Value) -> Result<i32> {
    v.as_i64()
        .and_then(|n| i32::try_from(n).ok())
        .ok_or_else(|| "Expected a 32-bit integer.".into())
}
fn vector<const N: usize>(v: &Value) -> Result<[f64; N]> {
    let a = array(v)?;
    ensure(a.len() == N, "Invalid vector size.")?;
    let mut result = [0.; N];
    for (x, n) in result.iter_mut().zip(a) {
        *x = number(n)?;
    }
    Ok(result)
}
fn rotation(v: &Value) -> Result<()> {
    let sum = vector::<4>(v)?.into_iter().map(|n| n * n).sum::<f64>();
    ensure((sum - 1.).abs() <= 0.0001, "Invalid quaternion.")
}
fn scale(v: &Value) -> Result<()> {
    ensure(
        vector::<3>(v)?.iter().all(|n| *n as f32 != 0.),
        "Invalid scale.",
    )
}

#[derive(Default)]
pub(super) struct Role {
    pub mesh: bool,
    pub image: bool,
}
pub(super) type Files = BTreeMap<String, Role>;

fn resource(v: &mut Value, key: &str, files: &mut Files, mesh: bool, image: bool) -> Result<()> {
    let raw = match v.get(key) {
        Some(path) => path.as_str().ok_or("Invalid resource path.")?,
        None => "",
    };
    if raw.is_empty() {
        v[key] = json!("");
        return Ok(());
    }
    let path = relative(raw)
        .map_err(|_| format!("Unsafe pack path: {raw}"))?
        .to_owned();
    if (mesh && !path.ends_with(".json")) || (image && !path.ends_with(".png")) {
        return Err(format!("Unexpected resource type: {path}"));
    }
    let role = files.entry(path.clone()).or_default();
    role.mesh |= mesh;
    role.image |= image;
    v[key] = path.into();
    Ok(())
}

fn item_schema(item: &mut Value, files: &mut Files) -> Result<()> {
    text(&item["name"])?;
    ensure(
        matches!(
            item["placement"].as_str(),
            Some("floor" | "wall" | "flooring" | "wallpaper" | "background")
        ),
        "Invalid placement type.",
    )?;
    for key in ["width", "depth", "height"] {
        positive(&item[key])?;
    }
    ensure(
        item["available"].is_boolean(),
        "Expected an availability flag.",
    )?;
    optional_text(item, &["category", "theme", "sourcePrefab"])?;
    for key in ["category", "theme"] {
        if item.get(key).is_none() {
            item[key] = json!("");
        }
    }
    if !item["bounds"].is_null() {
        let min = vector::<3>(&item["bounds"]["min"])?;
        let max = vector::<3>(&item["bounds"]["max"])?;
        ensure(
            min.into_iter().zip(max).all(|(a, b)| a <= b),
            "Inverted bounds.",
        )?;
    }
    resource(item, "modelPath", files, false, false)?;
    resource(item, "thumbnailPath", files, false, true)?;
    if item["parts"].is_null() {
        return Ok(());
    }
    for part in item["parts"].as_array_mut().ok_or("Invalid parts.")? {
        vector::<3>(&part["position"])?;
        rotation(&part["rotation"])?;
        scale(&part["scale"])?;
        optional_text(part, &["name"])?;
        if part.get("name").is_none() {
            part["name"] = json!("");
        }
        ensure(
            part.get("skinned").is_none_or(Value::is_boolean),
            "Expected a skinned flag.",
        )?;
        resource(part, "modelPath", files, false, false)?;
        resource(part, "meshJsonPath", files, true, false)?;
        for mat in part["materials"]
            .as_array_mut()
            .ok_or("Expected materials.")?
        {
            vector::<4>(&mat["color"])?;
            optional_text(mat, &["name", "sourceShader"])?;
            for (key, default) in [
                ("name", json!("")),
                ("transparent", json!(false)),
                ("cutoff", json!(0)),
                ("cull", json!(0)),
                ("textureOffset", json!([0, 0])),
                ("textureScale", json!([1, 1])),
            ] {
                if mat.get(key).is_none() {
                    mat[key] = default;
                }
            }
            ensure(
                mat["transparent"].is_boolean(),
                "Expected a transparent flag.",
            )?;
            number(&mat["cutoff"])?;
            number(&mat["cull"])?;
            vector::<2>(&mat["textureOffset"])?;
            vector::<2>(&mat["textureScale"])?;
            resource(mat, "texturePath", files, false, true)?;
        }
    }
    Ok(())
}

pub(super) fn catalog(raw: &[u8]) -> Result<(Value, Files)> {
    let mut catalog = strict_json(raw)?;
    ensure(
        catalog["version"].as_i64() == Some(1),
        "Only prepared catalog version 1 is supported.",
    )?;
    positive(&catalog["gridUnit"])?;
    optional_text(&catalog, &["region", "gameVersion"])?;
    let mut seen = HashSet::new();
    let mut files = Files::new();
    for item in catalog["items"]
        .as_array_mut()
        .ok_or("Expected catalog items.")?
    {
        let id = text(&item["id"])?.to_owned();
        if !seen.insert(id.clone()) {
            return Err(format!("Duplicate item {id}."));
        }
        item_schema(item, &mut files).map_err(|err| format!("Furniture {id}: {err}"))?;
    }
    Ok((catalog, files))
}

pub(super) fn mesh(bytes: &[u8]) -> Result<()> {
    let mesh = strict_json(bytes)?;
    let vertices = array(&mesh["vertices"])?;
    ensure(
        !vertices.is_empty() && vertices.len() % 3 == 0,
        "Expected XYZ vertex triples.",
    )?;
    let count = vertices.len() / 3;
    for (name, size) in [("vertices", 3), ("normals", 3), ("uv", 2)] {
        if mesh[name].is_null() {
            continue;
        }
        let values = array(&mesh[name])?;
        ensure(
            (values.is_empty() || values.len() == count * size)
                && values
                    .iter()
                    .all(|v| v.as_f64().is_some_and(|n| (n as f32).is_finite())),
            "Invalid mesh channel.",
        )?;
    }
    let submeshes = array(&mesh["submeshes"])?;
    ensure(!submeshes.is_empty(), "No submeshes.")?;
    for submesh in submeshes {
        let indices = array(&submesh["triangles"])?;
        ensure(
            indices.len() % 3 == 0
                && indices
                    .iter()
                    .all(|n| n.as_u64().is_some_and(|i| i < count as u64)),
            "Invalid triangle indices.",
        )?;
    }
    Ok(())
}

pub(crate) fn image(bytes: &[u8]) -> Result<()> {
    // Also check ancillary chunks that the streaming decoder can skip.
    let mut cursor = 8;
    let mut ended = false;
    while cursor + 12 <= bytes.len() {
        let len = u32::from_be_bytes(bytes[cursor..cursor + 4].try_into().unwrap()) as usize;
        let end = cursor + 12 + len;
        ensure(end <= bytes.len(), "Truncated PNG.")?;
        let chunk = &bytes[cursor + 4..end - 4];
        ensure(
            crc32fast::hash(chunk).to_be_bytes() == bytes[end - 4..end],
            "PNG checksum failed.",
        )?;
        cursor = end;
        if &chunk[..4] == b"IEND" {
            ended = len == 0 && end == bytes.len();
            break;
        }
    }
    ensure(ended, "Invalid PNG end chunk.")?;
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.ignore_checksums(false);
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    let info = decoder.read_header_info().map_err(|e| e.to_string())?;
    ensure(
        info.width <= 16384 && info.height <= 16384 && info.width * info.height <= 67108864,
        "PNG size exceeds limits.",
    )?;
    let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
    while reader.next_row().map_err(|e| e.to_string())?.is_some() {}
    reader.finish().map_err(|e| e.to_string())
}

fn times(keys: &[Value], duration: f64, value: impl Fn(&Value) -> Result<()>) -> Result<()> {
    let mut previous = -1.;
    for key in keys {
        let time = if key.is_number() {
            number(key)?
        } else {
            fields(key, &["time", "value"])?;
            number(&key["time"])?
        } as f32;
        ensure(
            time >= 0. && time <= duration as f32 && time > previous,
            "Track times must increase within their duration.",
        )?;
        previous = time;
        value(key)?;
    }
    Ok(())
}

pub(super) fn animation(bytes: &[u8], item: &Value) -> Result<Value> {
    let a = strict_json(bytes)?;
    fields(
        &a,
        &[
            "version",
            "itemId",
            "sourcePrefab",
            "status",
            "duration",
            "fps",
            "loop",
            "unsupportedReasons",
            "missingDependencies",
            "screenTracks",
            "transformTracks",
        ],
    )?;
    ensure(
        integer(&a["version"])? == 1 && text(&a["itemId"])? == item["id"],
        "Animation version or identity mismatch.",
    )?;
    let prefab = text(&a["sourcePrefab"])?;
    ensure(
        item["sourcePrefab"]
            .as_str()
            .is_none_or(|s| s.is_empty() || s == prefab),
        "Animation prefab mismatch.",
    )?;
    let status = text(&a["status"])?;
    ensure(
        matches!(
            status,
            "available" | "partial" | "unsupported" | "missing_dependency"
        ),
        "Unknown animation status.",
    )?;
    ensure(a["loop"].is_boolean(), "Invalid animation loop flag.")?;
    let duration = number(&a["duration"])?;
    let fps = number(&a["fps"])?;
    for key in ["unsupportedReasons", "missingDependencies"] {
        let reasons = optional_array(&a, key)?;
        ensure(
            reasons.iter().all(Value::is_string) && (status != "available" || reasons.is_empty()),
            "Invalid animation diagnostics.",
        )?;
    }
    let screens = optional_array(&a, "screenTracks")?;
    let transforms = optional_array(&a, "transformTracks")?;
    let playable = matches!(status, "available" | "partial");
    if playable {
        ensure(
            duration as f32 > 0.
                && fps as f32 > 0.
                && !(screens.is_empty() && transforms.is_empty()),
            "No playable tracks.",
        )?;
    }
    for track in screens {
        fields(
            track,
            &[
                "name",
                "nodePath",
                "texturePath",
                "blendMode",
                "localPosition",
                "localRotation",
                "localScale",
                "size",
                "color",
                "tilesX",
                "tilesY",
                "sortingOrder",
                "duration",
                "startDelay",
                "lifetime",
                "cycles",
                "scrollSpeedU",
                "scrollSpeedV",
                "loop",
                "stepScroll",
                "burstTimes",
                "frameCurve",
            ],
        )?;
        for key in ["name", "nodePath", "texturePath", "blendMode"] {
            text(&track[key])?;
        }
        vector::<3>(&track["localPosition"])?;
        rotation(&track["localRotation"])?;
        scale(&track["localScale"])?;
        vector::<4>(&track["color"])?;
        ensure(
            vector::<2>(&track["size"])?.iter().all(|n| *n as f32 > 0.),
            "Invalid screen dimensions.",
        )?;
        let x = integer(&track["tilesX"])?;
        let y = integer(&track["tilesY"])?;
        ensure(
            x > 0 && y > 0 && x.checked_mul(y).is_some(),
            "Invalid atlas size.",
        )?;
        integer(&track["sortingOrder"])?;
        for key in ["duration", "lifetime", "cycles"] {
            positive(&track[key])?;
        }
        ensure(number(&track["startDelay"])? >= 0., "Invalid screen delay.")?;
        number(&track["scrollSpeedU"])?;
        number(&track["scrollSpeedV"])?;
        ensure(
            track["loop"].is_boolean() && track["stepScroll"].is_boolean(),
            "Invalid screen flags.",
        )?;
        times(
            array(&track["burstTimes"])?,
            number(&track["duration"])?,
            |key| number(key).map(|_| ()),
        )?;
        times(array(&track["frameCurve"])?, 1., |key| {
            ensure(
                (0. ..=1.).contains(&number(&key["value"])?),
                "Invalid frame value.",
            )
        })?;
    }
    let mut seen = HashSet::new();
    for track in transforms {
        fields(
            track,
            &[
                "nodePath",
                "partIndex",
                "positionKeys",
                "rotationKeys",
                "scaleKeys",
            ],
        )?;
        text(&track["nodePath"])?;
        let index = integer(&track["partIndex"])?;
        ensure(
            index >= 0
                && (!playable
                    || (seen.insert(index)
                        && (index as usize) < item["parts"].as_array().map_or(0, Vec::len))),
            "Invalid or duplicate animated part.",
        )?;
        let mut count = 0;
        for key in ["positionKeys", "rotationKeys", "scaleKeys"] {
            let keys = optional_array(track, key)?;
            count += keys.len();
            times(keys, duration, |k| {
                if key == "rotationKeys" {
                    rotation(&k["value"])
                } else {
                    vector::<3>(&k["value"]).map(|_| ())
                }
            })?;
        }
        ensure(!playable || count > 0, "Empty transform track.")?;
    }
    Ok(a)
}
