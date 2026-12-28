use super::*;
use std::fs;
use tempfile::tempdir;

#[test]
#[ignore = "requires the local Global 1.93.454564 and final animation fixtures"]
fn private_pack_parity() {
    let project = Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(4)
        .unwrap();
    let roots = ["Assets/BlueCafe/Content", ".cache/sync-anim-test/final"]
        .map(|p| project.join(p).to_str().unwrap().to_owned());
    let data = tempdir().unwrap();
    let mut bank = Bank::load(vec![], data.path()).unwrap();
    let result = bank.stage(roots.to_vec()).unwrap();
    eprintln!(
        "Native pack verification: {}",
        json!({"fingerprint":result["fingerprint"],"sources":result["sources"]})
    );
    let original = &result["sources"][0];
    let animation = &result["sources"][1];
    assert_eq!(original["availableCount"], 1118);
    assert_eq!(
        original["fingerprint"],
        "892f70cf51bd610de8cb0ba8da1626ef9a1990c51cd01b23a64d772bccb653a6"
    );
    assert_eq!(animation["animationCount"], 3);
    assert_eq!(
        animation["fingerprint"],
        "42a5d78af47756e599124effc7896eeb05e60ae8d666b1a14b04e5773f7a6ad5"
    );
    let active = bank
        .adopt(result["stageId"].as_str().unwrap(), |_| Ok(()))
        .unwrap();
    let original_id = original["sourceId"].as_str().unwrap();
    let part = &active["catalog"]["items"][0]["parts"][0];
    let mesh = bank
        .resource(original_id, part["meshJsonPath"].as_str().unwrap())
        .unwrap();
    formats::mesh(&mesh).unwrap();
    let texture = bank
        .resource(
            original_id,
            part["materials"][0]["texturePath"].as_str().unwrap(),
        )
        .unwrap();
    formats::image(&texture).unwrap();
    assert_eq!(active["fingerprint"], result["fingerprint"]);
    for id in ["207307", "26305"] {
        let item = active["catalog"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == id)
            .unwrap();
        assert_eq!(item["ownerSourceId"], animation["sourceId"]);
        assert_eq!(item["animationStatus"], "partial");
        let raw = bank
            .resource(
                item["ownerSourceId"].as_str().unwrap(),
                item["animationPath"].as_str().unwrap(),
            )
            .unwrap();
        assert_eq!(formats::animation(&raw, item).unwrap()["itemId"], id);
    }
}

// Same minimal mesh, transform and pixel as web/packages/pack/src/pack.test.ts.
const MESH: &str =
    r#"{"vertices":[0,0,0,1,0,0,0,1,0],"normals":[],"uv":[],"submeshes":[{"triangles":[0,1,2]}]}"#;
fn png() -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==").unwrap()
}
fn fixture(root: &Path, id: &str) -> Value {
    fs::create_dir_all(root).unwrap();
    let value = json!({"version":1,"gridUnit":0.6,"items":[{
        "id":id,"name":"Test item","theme":"","placement":"floor","width":1,"depth":1,"height":1,
        "available":true,"thumbnailPath":"image.png","sourcePrefab":"source.prefab",
        "parts":[{"meshJsonPath":"mesh.json","position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1],
        "materials":[{"color":[1,1,1,1],"texturePath":"image.png","transparent":false}]}]
    }]});
    fs::write(root.join("catalog.json"), value.to_string()).unwrap();
    fs::write(root.join("mesh.json"), MESH).unwrap();
    fs::write(root.join("image.png"), png()).unwrap();
    value
}
fn animate(root: &Path) -> Value {
    let a = json!({
        "version":1,"itemId":"1001","sourcePrefab":"source.prefab","duration":2,"fps":30,"loop":true,
        "status":"available","screenTracks":[{"name":"screen","nodePath":"root/screen",
        "localPosition":[0,0,0],"localRotation":[0,0,0,1],"localScale":[1,1,1],"texturePath":"screen.png",
        "tilesX":4,"tilesY":4,"duration":2,"startDelay":0,"lifetime":2,"loop":true,"cycles":1,
        "burstTimes":[0,1],"frameCurve":[{"time":0,"value":0},{"time":1,"value":1}],
        "size":[1,1],"color":[1,1,1,1],"scrollSpeedU":0,"scrollSpeedV":1.5,"stepScroll":false,"blendMode":"alpha","sortingOrder":2}],
        "transformTracks":[{"nodePath":"root","partIndex":0,"rotationKeys":[{"time":0,"value":[0,0,0,1]}]}]
    });
    fs::create_dir_all(root.join("Animations")).unwrap();
    fs::write(root.join("Animations/1001.anim.json"), a.to_string()).unwrap();
    fs::write(root.join("screen.png"), png()).unwrap();
    a
}
fn path(p: &Path) -> String {
    p.to_str().unwrap().into()
}

#[test]
fn equivalent_resources_follow_the_owner_and_changed_files_are_refused() {
    let tmp = tempdir().unwrap();
    let first = tmp.path().join("First");
    let second = tmp.path().join("第二");
    fixture(&first, "1001");
    let mut item = fixture(&second, "1001");
    item["items"][0]["parts"][0]["meshJsonPath"] = json!("Assets/BlueCafe/Content/renamed.json");
    fs::rename(second.join("mesh.json"), second.join("renamed.json")).unwrap();
    fs::write(second.join("catalog.json"), item.to_string()).unwrap();
    animate(&second);
    let bank = Bank::load(
        vec![path(&first), path(&first.join(".")), path(&second)],
        &tmp.path().join("data"),
    )
    .unwrap();
    let info = bank.info();
    let item = &info["catalog"]["items"][0];
    let owner = info["sources"][1]["sourceId"].as_str().unwrap();
    assert_eq!(info["sources"].as_array().unwrap().len(), 2);
    assert_eq!(item["sourceIds"].as_array().unwrap().len(), 2);
    assert_eq!(item["ownerSourceId"], owner);
    assert_eq!(item["animationStatus"], "available");
    assert_eq!(item["parts"][0]["meshJsonPath"], "renamed.json");
    assert_eq!(
        bank.resource(owner, "renamed.json").unwrap(),
        MESH.as_bytes()
    );
    assert_eq!(bank.resource(owner, "screen.png").unwrap(), png());
    assert!(bank.resource(owner, "mesh.json").is_err());
    fs::write(second.join("unlisted.png"), png()).unwrap();
    assert!(bank.resource(owner, "unlisted.png").is_err());
    fs::write(second.join("screen.png"), b"changed").unwrap();
    assert_eq!(
        bank.resource(owner, "screen.png").unwrap_err().kind(),
        io::ErrorKind::InvalidData
    );
}

#[test]
fn reject_conflicting_bytes_grid_or_definitions_without_replacing_active() {
    let tmp = tempdir().unwrap();
    let first = tmp.path().join("first");
    let second = tmp.path().join("second");
    fixture(&first, "1001");
    let candidate = fixture(&second, "1001");
    let roots = vec![path(&first), path(&second)];
    let mut bank = Bank::load(vec![path(&first)], &tmp.path().join("data")).unwrap();
    let before = bank.info();
    for (field, value, expected) in [
        ("/items/0/theme", json!("Different"), "theme"),
        (
            "/items/0/parts/0/materials/0/transparent",
            json!(true),
            "transparent",
        ),
        ("/items/0/parts/0/position/0", json!(1), "position"),
        ("/gridUnit", json!(1), "Incompatible grid"),
    ] {
        let mut changed = candidate.clone();
        *changed.pointer_mut(field).unwrap() = value;
        fs::write(second.join("catalog.json"), changed.to_string()).unwrap();
        let message = bank.stage(roots.clone()).unwrap_err();
        assert!(
            message.contains("first") && message.contains("second") && message.contains(expected),
            "{message}"
        );
    }
    fixture(&second, "1001");
    fs::write(second.join("mesh.json"), format!("{MESH} ")).unwrap();
    assert!(
        bank.stage(roots.clone())
            .unwrap_err()
            .contains("meshJsonPath SHA-256")
    );
    fixture(&second, "1001");
    animate(&first);
    let mut animation = animate(&second);
    animation["fps"] = json!(60);
    fs::write(
        second.join("Animations/1001.anim.json"),
        animation.to_string(),
    )
    .unwrap();
    assert!(bank.stage(roots).unwrap_err().contains("animation SHA-256"));
    assert_eq!(bank.info(), before);
}

#[test]
fn rejects_malformed_catalog_and_unsafe_paths() {
    let tmp = tempdir().unwrap();
    let source = tmp.path().join("folder");
    let candidate = fixture(&source, "1001");
    let mut bank = Bank::load(vec![], &tmp.path().join("data")).unwrap();
    for (field, value) in [
        ("/version", json!(1.0)),
        ("/items/0/available", json!(1)),
        ("/items/0/width", json!(1e80)),
        ("/items/0/parts/0/scale", json!([1, 0, 1])),
        ("/items/0/parts/0/rotation", json!([0, 0, 0, 0])),
        ("/items/0/parts/0/meshJsonPath", json!("../mesh.json")),
        ("/items/0/thumbnailPath", json!("a//image.png")),
        ("/items/0/thumbnailPath", json!("C:/image.png")),
        ("/items/0/thumbnailPath", json!("/image.png")),
    ] {
        let mut invalid = candidate.clone();
        *invalid.pointer_mut(field).unwrap() = value;
        fs::write(source.join("catalog.json"), invalid.to_string()).unwrap();
        assert!(bank.stage(vec![path(&source)]).is_err(), "{field}");
    }
    let mut repeated = candidate.clone();
    repeated["items"]
        .as_array_mut()
        .unwrap()
        .push(candidate["items"][0].clone());
    fs::write(source.join("catalog.json"), repeated.to_string()).unwrap();
    assert!(
        bank.stage(vec![path(&source)])
            .unwrap_err()
            .contains("Duplicate item")
    );
    assert!(bank.stage(vec![path(tmp.path())]).is_err());
}

#[test]
fn unavailable_resources_are_per_item_and_do_not_cross_owners() {
    let tmp = tempdir().unwrap();
    let first = tmp.path().join("first");
    let second = tmp.path().join("second");
    let mut first_catalog = fixture(&first, "1001");
    first_catalog["items"][0]["thumbnailPath"] = json!("lost.png");
    fs::write(first.join("catalog.json"), first_catalog.to_string()).unwrap();
    fixture(&second, "2002");
    let mut bank = Bank::load(vec![], &tmp.path().join("data")).unwrap();
    for indices in ["[0,1,3]", "[0,1.0,2]", "[0,1,null]", "[0,NaN,2]"] {
        fs::write(second.join("mesh.json"), MESH.replace("[0,1,2]", indices)).unwrap();
        let info = bank.stage(vec![path(&first), path(&second)]).unwrap();
        let items = &info["catalog"]["items"];
        assert_eq!(items[0]["available"], true);
        assert_eq!(items[0]["thumbnailAvailable"], false);
        assert_eq!(items[1]["available"], false);
        assert_eq!(items[1]["thumbnailAvailable"], true);
        assert!(
            items[1]["diagnostics"][0]
                .as_str()
                .unwrap()
                .contains("mesh.json")
        );
    }
    fixture(&second, "2002");
    let mut broken = png();
    broken[45] ^= 1;
    fs::write(second.join("image.png"), broken).unwrap();
    let info = bank.stage(vec![path(&first), path(&second)]).unwrap();
    assert_eq!(info["catalog"]["items"][1]["available"], false);
    assert_eq!(info["catalog"]["items"][1]["thumbnailAvailable"], false);
}

#[test]
fn invalid_or_missing_animation_never_removes_static_furniture() {
    let tmp = tempdir().unwrap();
    let source = tmp.path().join("folder");
    fixture(&source, "1001");
    let animation = animate(&source);
    let mut bank = Bank::load(vec![], &tmp.path().join("data")).unwrap();
    for (field, value) in [
        ("/screenTracks/0/tilesX", json!(4.0)),
        ("/screenTracks/0/tilesX", json!(0)),
        ("/screenTracks/0/burstTimes/1", json!(0)),
        ("/screenTracks/0/texturePath", json!("missing.png")),
        ("/screenTracks/0/texturePath", json!("../screen.png")),
        ("/transformTracks/0/partIndex", json!(1)),
        (
            "/transformTracks/0/rotationKeys/0/value",
            json!([0, 0, 0, 0]),
        ),
        ("/fps", json!(1e80)),
        ("/sourcePrefab", json!("different")),
    ] {
        let mut invalid = animation.clone();
        *invalid.pointer_mut(field).unwrap() = value;
        fs::write(
            source.join("Animations/1001.anim.json"),
            invalid.to_string(),
        )
        .unwrap();
        let info = bank.stage(vec![path(&source)]).unwrap();
        let item = &info["catalog"]["items"][0];
        assert_eq!(item["available"], true);
        assert_eq!(item["animationStatus"], "unavailable", "{field}");
        assert!(item["animationPath"].is_null());
        assert!(item["animationReason"].is_string());
    }
}

#[test]
fn startup_conflict_keeps_prior_definitions_offline_until_explicit_relink() {
    let tmp = tempdir().unwrap();
    let first = tmp.path().join("first");
    let second = tmp.path().join("second");
    let data = tmp.path().join("data");
    fixture(&first, "1001");
    let mut changed = fixture(&second, "1001");
    let roots = vec![path(&first), path(&second)];
    let initial = Bank::load(roots.clone(), &data).unwrap().info();
    changed["items"][0]["width"] = json!(2);
    fs::write(second.join("catalog.json"), changed.to_string()).unwrap();
    let mut bank = Bank::load(roots.clone(), &data).unwrap();
    let offline = bank.info();
    assert_eq!(offline["catalog"]["items"][0]["width"], 1);
    assert_eq!(offline["catalog"]["items"][0]["available"], false);
    for source in offline["sources"].as_array().unwrap() {
        assert_eq!(source["available"], false);
        assert!(source["error"].as_str().unwrap().contains("width"));
        assert!(
            bank.resource(source["sourceId"].as_str().unwrap(), "mesh.json")
                .is_err()
        );
    }
    assert!(bank.stage(roots.clone()).is_err());
    fixture(&second, "1001");
    let stage = bank.stage(roots).unwrap();
    assert_eq!(
        bank.adopt(stage["stageId"].as_str().unwrap(), |_| Ok(()))
            .unwrap(),
        initial
    );
}

#[test]
fn staging_rehashes_and_rolls_back_snapshots_if_persistence_fails() {
    let tmp = tempdir().unwrap();
    let first = tmp.path().join("first");
    let second = tmp.path().join("second");
    let data = tmp.path().join("data");
    fixture(&first, "1001");
    let roots = vec![path(&first), path(&second)];
    let mut bank = Bank::load(vec![path(&first)], &data).unwrap();
    assert!(bank.stage(roots.clone()).is_err());
    let initial = bank.info();
    fixture(&second, "2002");
    fixture(&first, "3003");
    let stale = bank.stage(roots.clone()).unwrap();
    let before = fs::read_dir(data.join("pack-snapshots")).unwrap().count();
    assert_eq!(before, 1);
    fs::write(second.join("mesh.json"), format!("{MESH} ")).unwrap();
    assert!(
        bank.adopt(stale["stageId"].as_str().unwrap(), |_| panic!())
            .unwrap_err()
            .contains("changed")
    );
    let candidate = bank.stage(roots.clone()).unwrap();
    assert!(bank.adopt("wrong", |_| panic!()).is_err());
    assert_eq!(
        bank.adopt(candidate["stageId"].as_str().unwrap(), |r| {
            assert_eq!(r, roots);
            Err("Disk full".into())
        })
        .unwrap_err(),
        "Disk full"
    );
    assert_eq!(bank.info(), initial);
    fs::rename(&first, tmp.path().join("old-first")).unwrap();
    fs::rename(&second, tmp.path().join("old-second")).unwrap();
    let retained = Bank::load(roots, &data).unwrap().info();
    assert_eq!(retained["catalog"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(retained["catalog"]["items"][0]["id"], "1001");
    assert_eq!(retained["catalog"]["items"][0]["available"], false);
}

#[test]
fn corrupt_or_absent_saved_folders_still_allow_setup() {
    let tmp = tempdir().unwrap();
    let first = tmp.path().join("first");
    let missing = tmp.path().join("missing");
    let data = tmp.path().join("data");
    fixture(&first, "1001");
    fs::write(first.join("catalog.json"), "malformed").unwrap();
    let mut bank = Bank::load(vec![path(&first), path(&missing)], &data).unwrap();
    let info = bank.info();
    assert_eq!(info["catalog"]["items"], json!([]));
    for source in info["sources"].as_array().unwrap() {
        assert_eq!(source["available"], false);
        assert!(source["error"].is_string());
    }
    fixture(&first, "1001");
    assert_eq!(
        bank.stage(vec![path(&first)]).unwrap()["sources"][0]["availableCount"],
        1
    );
}

#[cfg(unix)]
#[test]
fn symlinks_are_rejected_before_and_after_adoption() {
    use std::os::unix::fs::symlink;
    let tmp = tempdir().unwrap();
    let first = tmp.path().join("first");
    let alias = tmp.path().join("alias");
    fixture(&first, "1001");
    animate(&first);
    let mut bank = Bank::load(vec![path(&first)], &tmp.path().join("data")).unwrap();
    let info = bank.info();
    let source = info["sources"][0]["sourceId"].as_str().unwrap();
    symlink(&first, &alias).unwrap();
    assert!(bank.stage(vec![path(&alias)]).is_err());
    fs::remove_file(first.join("screen.png")).unwrap();
    symlink("image.png", first.join("screen.png")).unwrap();
    let candidate = bank.stage(vec![path(&first)]).unwrap();
    assert_eq!(candidate["catalog"]["items"][0]["available"], true);
    assert_eq!(
        candidate["catalog"]["items"][0]["animationStatus"],
        "unavailable"
    );
    assert!(bank.resource(source, "screen.png").is_err());
    fs::rename(first.join("mesh.json"), first.join("saved.json")).unwrap();
    symlink("saved.json", first.join("mesh.json")).unwrap();
    assert!(bank.stage(vec![path(&first)]).is_err());
    assert!(bank.resource(source, "mesh.json").is_err());
    fs::rename(&first, tmp.path().join("original")).unwrap();
    symlink("original", &first).unwrap();
    assert!(bank.resource(source, "image.png").is_err());
}
