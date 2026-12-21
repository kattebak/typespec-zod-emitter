import "./main.tsp";
model WireBase { id: string; }
model WireA extends WireBase { kind: "A"; label: string; }
model WireB { ...WireBase; kind: "B"; status: Status; revision: Revision; }
@discriminated(#{ envelope: "none", discriminatorPropertyName: "kind" })
union Wire { A: WireA, B: WireB }
@TypeSpec.OpenAPI.extension("additionalProperties", false)
@TypeSpec.OpenAPI.extension("minProperties", 1)
model ClosedBase { id: string; }
model ClosedA extends ClosedBase { kind: "A"; }
model ClosedB extends ClosedBase { kind: "B"; }
@discriminated(#{ envelope: "none", discriminatorPropertyName: "kind" })
union ClosedWire { A: ClosedA, B: ClosedB }
