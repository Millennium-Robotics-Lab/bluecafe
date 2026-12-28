import * as THREE from "three";
import type { Item, MaterialSpec, Part } from "@bluecafe/core";

type Profile = {
  prefab: string;
  frame: string;
  cover: string;
  hole: string;
  scenery: string[];
  visible: string[];
  odyssey?: string;
};
const profiles: Record<string, Profile> = {
  "26305": {
    prefab: "Assets/_MX/AddressableAsset/Cafe/my_odyssey_01_wallacc_01.prefab",
    frame: "OL_my_odyssey_01_wallacc_01_95705d9f7bec.mesh",
    cover: "my_odyssey_01_wallacc_01_cover",
    hole: "my_odyssey_01_wallacc_01_hole",
    scenery: ["my_odyssey_01_wallacc_01_out"],
    visible: [],
    odyssey: "my_odyssey_01_wallacc_01",
  },
  "26306": {
    prefab: "Assets/_MX/AddressableAsset/Cafe/my_odyssey_01_wallacc_02.prefab",
    frame: "OL_my_odyssey_01_wallacc_02_5a6f6143ed5b.mesh",
    cover: "my_odyssey_01_wallacc_02_cover",
    hole: "my_odyssey_01_wallacc_02_hole",
    scenery: [
      "my_odyssey_01_wallacc_02_out_01",
      "my_odyssey_01_wallacc_02_out_02",
      "my_odyssey_01_wallacc_02_out_03",
    ],
    visible: [],
    odyssey: "my_odyssey_01_wallacc_02",
  },
  "210394": {
    prefab: "Assets/_MX/AddressableAsset/Cafe/my_event088_retractwindow.prefab",
    frame: "OL_my_event088_retractwindow_325704fc2195.mesh",
    cover: "my_event088_retractwindow_cover",
    hole: "my_event088_retractwindow_hole",
    scenery: ["my_event088_retractwindow_out"],
    visible: ["my_event088_retractwindow", "my_event088_retractwindow_a"],
  },
  "22116": {
    prefab: "Assets/_MX/AddressableAsset/Cafe/my_wildhunt_01_window_01.prefab",
    frame: "OL_my_wildhunt_01_window_01_fa4a471f5287.mesh",
    cover: "my_wildhunt_01_wilndow_01_cover",
    hole: "my_wildhunt_01_wilndow_01_hole",
    scenery: ["my_wildhunt_01_wilndow_01_out"],
    visible: ["my_wildhunt_01_window_01"],
  },
  "19212": {
    prefab:
      "Assets/_MX/AddressableAsset/Cafe/my_millenniumlounge_01_window_02.prefab",
    frame: "OL_my_millenniumlounge_01_window_02_01727585341e.mesh",
    cover: "my_millenniumlounge_01_window_02_cover",
    hole: "my_millenniumlounge_01_window_02_hole",
    scenery: ["my_millenniumlounge_01_window_02_out"],
    visible: ["my_millenniumlounge_01_window_02"],
  },
  "23309": {
    prefab: "Assets/_MX/AddressableAsset/Cafe/my_carrier_01_wallcc_03.prefab",
    frame: "OL_my_carrier_01_wallcc_03_78066a403da0.mesh",
    cover: "my_carrier_01_wallcc_03_cover",
    hole: "my_carrier_01_wallcc_03_hole",
    scenery: [
      "my_carrier_01_wallcc_03_out_01",
      "my_carrier_01_wallcc_03_out_02",
    ],
    visible: ["my_carrier_01_wallcc_03"],
  },
  "23302": {
    prefab: "Assets/_MX/AddressableAsset/Cafe/my_carrier_01_bridge_01.prefab",
    frame: "OL_my_carrier_01_bridge_01_ff4c81d48d3d.mesh",
    cover: "my_carrier_01_bridge_01_cover",
    hole: "my_carrier_01_bridge_01_hole",
    scenery: ["my_carrier_01_bridge_01_out"],
    visible: ["my_carrier_01_bridge_01"],
  },
  "15300": {
    prefab:
      "Assets/_MX/AddressableAsset/Cafe/my_gehennaparty_01_balcony_01.prefab",
    frame: "OL_my_gehennaparty_01_balcony_01_acd1c6e1caa2.mesh",
    cover: "my_gehennaparty_01_balcony_01_cover",
    hole: "my_gehennaparty_01_balcony_01_hole",
    scenery: [
      "my_gehennaparty_01_balcony_01_out",
      "my_gehennaparty_01_balcony_01_sky",
      "my_gehennaparty_01_balcony_01_outtable",
    ],
    visible: ["my_gehennaparty_01_balcony_01"],
  },
  "22309": {
    prefab: "Assets/_MX/AddressableAsset/Cafe/my_wildhunt_01_wallcc_03.prefab",
    frame: "OL_my_wildhunt_01_wallcc_03_572ed4d36149.mesh",
    cover: "my_wildhunt_01_wallcc_03_cover",
    hole: "my_wildhunt_01_wallcc_03_hole",
    scenery: ["my_wildhunt_01_wallcc_03_out"],
    visible: ["my_wildhunt_01_wallcc_03"],
  },
  "18304": {
    prefab:
      "Assets/_MX/AddressableAsset/Cafe/my_hyakkiyako_01_balcony_01.prefab",
    frame: "OL_my_hyakkiyako_01_balcony_01_d3b83af3b9f2.mesh",
    cover: "my_hyakkiyako_01_balcony_01_cover",
    hole: "my_gehennaparty_01_balcony_01_hole",
    scenery: [
      "my_hyakkiyako_01_balcony_01_out",
      "my_hyakkiyako_01_balcony_01_sky",
    ],
    visible: ["my_hyakkiyako_01_balcony_01"],
  },
  "23304": {
    prefab: "Assets/_MX/AddressableAsset/Cafe/my_carrier_01_kitchen_01.prefab",
    frame: "OL_my_carrier_01_kitchen_01_61b5aaec54ab.mesh",
    cover: "my_carrier_01_kitchen_01_cover",
    hole: "my_carrier_01_kitchen_01_hole",
    scenery: ["my_carrier_01_kitchen_01_out"],
    visible: ["my_carrier_01_kitchen_01"],
  },
  "23112": {
    prefab: "Assets/_MX/AddressableAsset/Cafe/my_carrier_01_door_01.prefab",
    frame: "OL_my_event088_door_01_d67185e56286.mesh",
    cover: "my_carrier_01_door_01_cover",
    hole: "my_carrier_01_door_01_hole",
    scenery: ["my_carrier_01_door_01_out"],
    visible: ["my_carrier_01_door_01"],
  },
};
const wallpapers = new Set([
  "my_abydosclassroom_01_wall",
  "my_ariussummer_01_wall",
  "my_autumnsports_01_wall",
  "my_cafe_01_b_wall_02",
  "my_carrier_01_wall",
  "my_chocolatecafe_01_p_wall",
  "my_defaultroom_wall",
  "my_game_01_p_wall_01",
  "my_game_01_p_wall_01_emission 1",
  "my_gamedevdept_01_wall",
  "my_gehennaparty_01_wall",
  "my_halloween_01_p_wall",
  "my_highlander_01_wall",
  "my_hotsprings_01_wall",
  "my_hyakkiyako_01_wall",
  "my_military_01_wall",
  "my_millenniumlounge_01_wall",
  "my_millenniumlounge_01_wall_e",
  "my_newyearpath_wall",
  "my_poolparty_01_b_wall",
  "my_seahouse_01_wall",
  "my_shoppingmall_01_wall",
  "my_sunshineresort_01_wall",
  "my_teaparty_01_wall",
  "my_trinityclassroom_01_wall",
  "my_valkyrieacademy_01_wall",
  "my_wildhunt_01_wall",
]);
export function profile(item: Item): Profile | undefined {
  const p = profiles[item.id];
  return p?.prefab === item.sourcePrefab ? p : undefined;
}
function mask(p: Profile, s: MaterialSpec) {
  return (
    s.sourceShader ===
      (p.odyssey ? "-8245771139842610876" : "5288470620394130926") &&
    (s.name === p.cover || s.name === p.hole)
  );
}
function scenery(p: Profile, s: MaterialSpec) {
  return (
    s.sourceShader ===
      (p.odyssey ? "4108838956398087977" : "-7760562892369693708") &&
    p.scenery.includes(s.name)
  );
}
export function isFramingHelper(item: Item, part: Part) {
  const p = profile(item);
  return !!p && !!part.materials?.some((s) => mask(p, s) || scenery(p, s));
}
export function applySurface(
  item: Item,
  s: MaterialSpec,
  m: THREE.Material,
): number {
  let queue = m.blending === THREE.NoBlending ? 2000 : 3000;
  const stencil = (
    ref: number,
    func: THREE.StencilFunc = THREE.NotEqualStencilFunc,
  ) => {
    m.stencilWrite = true;
    m.stencilRef = ref;
    m.stencilFunc = func;
    m.stencilZPass = THREE.KeepStencilOp;
  };
  const pass = (q: number, alpha: boolean, ref = 0) => {
    queue = q;
    m.side = THREE.FrontSide;
    m.blending = alpha ? THREE.NormalBlending : THREE.NoBlending;
    m.depthWrite = !alpha;
    m.depthTest = true;
    if (ref) stencil(ref);
  };
  if (
    item.placement === "wallpaper" &&
    ((s.sourceShader === "-7760562892369693708" && wallpapers.has(s.name)) ||
      (s.sourceShader === "4108838956398087977" &&
        s.name === "my_shanhaijing_01_wall"))
  ) {
    stencil(7);
    m.side = THREE.DoubleSide;
    return 1989;
  }
  const companion =
    item.id === "26207"
      ? "my_odyssey_01_partition_04"
      : item.id === "26211"
        ? "my_odyssey_01_table_02"
        : item.id === "26304"
          ? "my_odyssey_01_table_04"
          : null;
  if (
    companion &&
    item.sourcePrefab ===
      `Assets/_MX/AddressableAsset/Cafe/${companion}.prefab` &&
    s.name === companion + "_a" &&
    s.sourceShader ===
      (item.id === "26207" ? "-8678996592869746170" : "-4768668217886906681")
  ) {
    pass(item.id === "26207" ? 2900 : 3000, true);
    return queue;
  }
  const p = profile(item);
  if (!p) return queue;
  if (mask(p, s)) {
    stencil(s.name === p.cover ? 4 : 7, THREE.GreaterEqualStencilFunc);
    m.stencilZPass = THREE.ReplaceStencilOp;
    m.colorWrite = false;
    m.depthWrite = false;
    m.depthTest = false;
    m.side = THREE.FrontSide;
    queue = s.name === p.cover ? 1974 : 1979;
  } else if (p.odyssey) {
    if (scenery(p, s)) pass(1984, false, 4);
    else if (s.sourceShader === "-8678996592869746170" && s.name === p.odyssey)
      pass(2000, false);
    else if (p.odyssey === "my_odyssey_01_wallacc_01") {
      if (
        s.sourceShader === "-8678996592869746170" &&
        s.name === p.odyssey + "_a"
      )
        pass(2900, true);
      if (
        s.sourceShader === "4108838956398087977" &&
        s.name === p.odyssey + "_jellyfish_body"
      )
        pass(2900, true, 4);
      if (
        s.sourceShader === "7620170796668752503" &&
        s.name === p.odyssey + "_jellyfish_head"
      )
        pass(3000, false, 4);
    }
  } else if (scenery(p, s)) {
    stencil(4);
    m.side = THREE.FrontSide;
    queue = 1984;
  } else if (
    s.sourceShader === "7599522721102763880" &&
    p.visible.includes(s.name)
  ) {
    m.side = THREE.FrontSide;
    queue = s.transparent ? 2900 : 2000;
  }
  return queue;
}
