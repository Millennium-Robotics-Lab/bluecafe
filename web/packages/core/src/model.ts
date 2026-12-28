// Optional wire members stay absent when a legacy document is opened and saved.
export interface Position {
  x: number
  y: number
  z: number
}
export interface Room {
  width: number
  depth: number
  wallHeight: number
  grid: number
  centerX?: number
  centerZ?: number
}
export interface Area {
  id: string
  name: string
  color?: string
  flooringId?: string
  wallpaperId?: string
  vertices: Position[]
}
export interface WallOpening {
  id: string
  wallId: string
  along: number
  width: number
  bottom: number
  height: number
}
export interface Instance {
  instanceId: string
  furnitureId: string
  position: Position
  quarterTurns: number
  wallId?: string
  wallAlong?: number
  wallGridPhase?: number
  legacyWallFootprint?: boolean
}
export interface Layout {
  version: number
  name: string
  room: Room
  instances: Instance[]
  areas?: Area[]
  openings?: WallOpening[]
}
export interface BoundsData {
  min: number[]
  max: number[]
}
export interface MaterialSpec {
  name: string
  texturePath: string
  sourceShader?: string
  color: number[]
  textureScale: number[]
  textureOffset: number[]
  transparent: boolean
  cutoff: number
  cull: number
}
export interface Part {
  name: string
  modelPath?: string
  meshJsonPath: string
  position: number[]
  rotation: number[]
  scale: number[]
  materials: MaterialSpec[]
  skinned?: boolean
}
export type PlacementType = 'floor' | 'wall' | 'flooring' | 'wallpaper' | 'background'
export interface Item {
  id: string
  name: string
  placement: PlacementType
  width: number
  depth: number
  height: number
  available: boolean
  category: string
  theme: string
  bounds?: BoundsData
  parts?: Part[]
  modelPath?: string
  thumbnailPath?: string
  sourcePrefab?: string
  availability?: string
  sourceAlias?: string
  sourceRegion?: string
  sourceRelease?: string
  sourceCatalog?: string
  provenancePath?: string
  sourceBundles?: string[]
  ownerSourceId?: string
  sourceIds?: string[]
  thumbnailAvailable?: boolean
  animationPath?: string
  animationStatus?: string
  animationReason?: string
  diagnostics?: string[]
}
export interface SupplementData {
  region: string
  release: string
  milestone?: string
  sourceCatalog?: string
  evidence?: string
  patchVersion?: number
  added?: number
}
export interface Catalog {
  version: number
  gridUnit: number
  items: Item[]
  region?: string
  gameVersion?: string
  patchVersion?: number
  metadataSource?: string
  sourceCatalog?: string
  coordinates?: string
  supplements?: SupplementData[]
}
export interface CommandResult {
  success: boolean
  code: string
  message: string
  revision: number
  affectedIds: string[]
  instanceIds: string[]
}
export interface CommandPreview {
  candidate: Layout
  result: CommandResult
}
export interface AreaMovePlan {
  readonly revision: number
  readonly areaId: string
  readonly includeFurniture: boolean
  readonly memberIds: readonly string[]
}

export const defaultWallHeight = 4.8
export function defaultRoom(): Room {
  return { width: 18, depth: 18, grid: 0.6, wallHeight: defaultWallHeight, centerX: 0, centerZ: 0 }
}
export function emptyLayout(name = 'Untitled cafe'): Layout {
  return { version: 1, name, room: defaultRoom(), instances: [], areas: [], openings: [] }
}

export class ValidationError extends Error {
  readonly code: string
  readonly affectedIds: string[]
  constructor(code: string, message: string, ...ids: string[]) {
    super(message)
    this.name = 'ValidationError'
    this.code = code
    this.affectedIds = ids
  }
}
export function requireValid(
  condition: unknown,
  code: string,
  message: string,
  ...ids: string[]
): asserts condition {
  if (!condition) throw new ValidationError(code, message, ...ids)
}
export function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(Math.fround(value))
}
export function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}
