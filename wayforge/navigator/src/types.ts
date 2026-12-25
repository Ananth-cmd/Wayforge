// Shared data contract. Building = the published .wfb (as JSON). Route = what #4's backend returns.
// Coordinates are metres, [x, z] on the floor plane, z = north.

export type Vec2 = [number, number]

export type Wall = { a: Vec2; b: Vec2; thickness: number; exterior?: boolean } // exterior: true when the wall has a room on one side only
export type Door = { a: Vec2; b: Vec2 } // door opening span in its wall: start and end points
export type Window = { a: Vec2; b: Vec2; sill: number; height: number; thickness: number } // window span on a wall; sill and height in metres above the floor

export type Level = {
  index: number
  name: string
  elevation: number
  height: number
  floors: Vec2[][] // floor slab outlines
  walls: Wall[]
  doors?: Door[]
  windows?: Window[]
}

export type NodeKind = 'room' | 'turn' | 'stairs' | 'lift'
export type Node = { id: string; label: string; level: number; pos: Vec2; kind: NodeKind }

export type EdgeKind = 'walk' | 'stairs' | 'lift'
export type Edge = { from: string; to: string; kind: EdgeKind; bidirectional: boolean; blocked: boolean; extraCost: number }

export type Poi = { id: string; name: string; code: string; node: string; category: string; description: string; startingPoint: boolean }

export type Building = {
  format: string
  version: number
  id: string
  name: string
  site: string
  floorHeight: number
  illustrative: boolean
  units: 'm'
  levels: Level[]
  nodes: Node[]
  edges: Edge[] // same-floor
  links: Edge[] // between floors (stairs, lift)
  pois: Poi[]
  surroundings?: Site
  blockColours?: Record<string, string> // block name (E2) -> "#rrggbb", picked in the Studio. Drawing only
  blockFacades?: Record<string, FacadeSpec> // block name (E2) -> exterior finish. Drawing only
}

// Exterior finish of a block, repeated on every floor. Colours are "#rrggbb", sizes metres (see
// "Block facades" in docs/fileformat.md). Values are validated and limited by the backend (navigatorBuildingAdapter.ts).
export type FacadeSpec = {
  wall: string
  windows?: {
    style: 'separate' | 'ribbon' | 'full' // single windows, one strip along the floor, or glass from floor to ceiling
    glass: string
    frame: string
    spacing: number     // centre to centre of the windows, or between the frame posts of a strip or glass wall
    width: number       // separate windows only
    height: number      // separate and ribbon
    sill: number        // height of the glass above the floor; separate and ribbon
    staggered: boolean  // separate windows only: every second floor moved along by half a spacing
    hood?: string       // separate windows only: colour of a sunshade box over each window
  }
  band?: { colour: string; height: number }                  // floor slab edge
  fins?: { colour: string; width: number; spacing: number }  // upright strips
  slats?: { colour: string; height: number; spacing: number } // level strips
  planting?: boolean  // plants along the foot of each floor
  roof?: string
}

// Surroundings of the building (the .wfb "site" object) in level coordinates, metres. Drawn here; the engine already
// built the outdoor paths from its walkways into the published edges, so routing doesn't read it.
export type Site = {
  source: string
  bounds: [number, number, number, number] // x0, z0, x1, z1
  areas: { kind: string; name: string; polygon: Vec2[] }[] // kind: water, park, grass, trees or plaza
  roads: { kind: string; name: string; width: number; bridge?: boolean; points: Vec2[] }[] // kind: road, path or cycle; width in metres; bridge: carried over the ground
  buildings: { name: string; kind: string; levels: number; polygon: Vec2[] }[] // neighbouring buildings; levels is the storey count
  landmarks: { name: string; kind: string; pos: Vec2 }[] // kind: mrt, bus, food, shop or park
  bridges: { room: string; colour: string }[] // room: place id of a link bridge; colour: "#rrggbb"
}

// A route found by findRoute (api.ts)
export type Route = {
  nodes: string[] // start ... destination (node ids)
  passages: EdgeKind[] // how each leg is travelled (nodes.length - 1)
  metres: number // metres actually walked (lift and stair rides not counted)
  minutes: number // walking time plus lift and stair time, at least 1
  cost: number // what the search minimised, in metres of walking: walk + lift waits / floors + stairs + extra path costs
}
