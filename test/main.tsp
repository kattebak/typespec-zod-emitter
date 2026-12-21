import "@kattebak/typespec-zod-emitter";
import "@typespec/http";
import "@typespec/openapi";

using Http;

enum Revision { First: 1, Second: 2 }
enum Status {
	Active,
	Inactive,
	Pending,
}

enum Priority {
	Low: "low",
	Medium: "medium",
	High: "high",
}

model User {
	id: string;
	name: string;
	email: string;
	age?: int32;
	isActive: boolean;
	status: Status;
	priority: Priority;
}

model Post {
	id: string;
	title: string;
	content: string;
	authorId: string;
	tags: string[];
	metadata: Record<string>;
	published: boolean;
	createdAt: utcDateTime;
}

model Address {
	street: string;
	city: string;
	zipCode: string;
	country: string;
}

model Profile {
	userId: string;
	bio?: string;
	avatar?: string;
	address: Address;
	socialLinks: string[];
}

model ApiResponse<T> {
	success: boolean;
	data: T;
	error?: string;
}

// Test generic template - should NOT be emitted
model ResultList<T> {
  continuationToken?: string;
  items: T[];
}

// Test concrete instantiation - SHOULD be emitted
model UserList {
  ...ResultList<User>;
}

// Test anonymous object edge case
model Item {
  id: string;
  name: string;
}

model ItemUpload {
  item: Item;
  // edge case: anonymous object rendered as schema
  urls: {
    s3: string;
  };
}

// Test more complex anonymous objects
model ComplexUpload {
  metadata: {
    author: string;
    tags: string[];
    settings?: {
      visibility: "public" | "private";
      downloadable: boolean;
    };
  };
}

// Test edge case: empty anonymous object
model EmptyObjectTest {
  emptyData: {};
}

// Test lifecycle transformations (Create/Update)
// This tests the edge case where lifecycle-transformed models
// like Create<T> generate inline schemas instead of broken references

model ProductAttribute {
  @visibility(Lifecycle.Read)
  attributeId: string;

  @visibility(Lifecycle.Read)
  productId: string;

  @visibility(Lifecycle.Read, Lifecycle.Create)
  key: string;

  value: string;
}

model Product {
  @visibility(Lifecycle.Read)
  productId: string;

  @visibility(Lifecycle.Read, Lifecycle.Create)
  name: string;

  @visibility(Lifecycle.Read, Lifecycle.Create)
  price: float64;

  @visibility(Lifecycle.Read, Lifecycle.Create)
  inStock: boolean;

  @visibility(Lifecycle.Read, Lifecycle.Create)
  attributes: ProductAttribute[];

  @visibility(Lifecycle.Read)
  createdAt: int64;

  @visibility(Lifecycle.Read)
  updatedAt: int64;
}

// These use lifecycle transforms which create synthetic models
model ProductCreateParams is Create<Product>;
model ProductUpdateParams is Update<Product>;
model ProductAttributeCreateParams is Create<ProductAttribute>;
model ProductAttributeUpdateParams is Update<ProductAttribute>;

// Test edge case: property names that need quoting
model InvalidIdentifiers {
  "kebab-case": string;
  "with space": string;
  "123numeric": string;
  "special@char": string;
  normalKey: string;
}


// Test invalid identifiers in anonymous objects
model AnonymousWithInvalidKeys {
  data: {
    "kebab-case": string;
    "another-kebab": int32;
    validKey: boolean;
  };
}

// Test JavaScript reserved words
model ReservedWords {
  "class": string;
  "const": string;
  "return": string;
  "function": string;
  normalProp: string;
}

// Test url scalar — must emit z.string().url(), not z.string()
model Website {
  homepage: url;
  feed?: url;
}

// Test derived scalar that extends url — must still emit z.string().url()
scalar httpsUrl extends url;

model SecureLink {
  target: httpsUrl;
}

// Test base-model inheritance: a model that `extends` a base must emit ALL
// inherited properties (base + own), with subclass properties overriding on
// a name collision.
model Animal {
  animalId: string;
  legs: int32;
  status: string;
}

model Dog extends Animal {
  breed: string;
  // overrides the inherited `status` (string) with a narrower literal type
  status: "goodBoy";
}

enum Kind {
	A: "A",
	B: "B",
}

model Alpha {
	kind: Kind.A;
	a: string;
}

model Beta {
	kind: Kind.B;
	b: string;
}

@discriminated(#{ envelope: "none", discriminatorPropertyName: "kind" })
union Shape {
	A: Alpha,
	B: Beta,
}

model ShapeList {
	items: Shape[];
}

// Regression test: a model-typed property inherited from a base model must
// still be tracked as a topological-sort dependency. `NestedBase` and
// `NestedTarget` live in a namespace that is collected AFTER root-level
// models, so `TopSub` (root-level, extends the namespaced base) is added to
// the emitter's model list before `NestedTarget` is. If the dependency walk
// only looked at `TopSub`'s own properties (missing the inherited `ref`
// property), the topological sort would emit `TopSubSchema` before
// `NestedTargetSchema`, producing a forward reference that throws at import
// time.
namespace OrderingRegression {
  model NestedTarget {
    label: string;
  }

  model NestedBase {
    ref: NestedTarget;
  }
}

model TopSub extends OrderingRegression.NestedBase {
  ownField: string;
}

// HTTP operations drive the emitted operation map and request-validation
// middleware. `Widget` keeps a read-only key, so the create body exercises the
// visibility-filtered payload while `ProductCreateParams` exercises the
// named-schema reference.
model Widget {
  @visibility(Lifecycle.Read)
  widgetId: string;

  name: string;
  quantity: int32;
  tags?: string[];
}

model WidgetUpdateParams is Update<Widget>;

@service(#{ title: "Widget Service" })
@route("/widgets")
namespace Widgets {
  @get
  op list(@query status?: Status): Widget[];

  @post
  op create(@body widget: Widget): Widget;

  @route("/{widgetId}")
  @get
  op read(@path widgetId: string): Widget;

  @route("/{widgetId}")
  @patch
  op update(@path widgetId: string, @body widget: WidgetUpdateParams): Widget;

  @route("/{widgetId}/attachments")
  @post
  op attach(
    @path widgetId: string,
    @header contentType: "text/plain",
    @body contents: string,
  ): void;

  @route("/products")
  @post
  op createProduct(@body product: ProductCreateParams): Product;

  @route("/constrained")
  @post
  op createConstrained(@body payload: Constrained): Constrained;
}

// Test constraint decorators — each must reach the generated zod schema.
// A scalar-level constraint must flow through to every property typed with
// that scalar (the outage this guards against: a 36-char crypto.randomUUID()
// passing a `z.string()` that should have been length-bounded to 25).
@minLength(25)
@maxLength(25)
scalar ShortId extends string;

@format("uuid")
scalar Uuid extends string;

model Constrained {
  id: ShortId;
  externalId: Uuid;

  @minLength(2)
  @maxLength(8)
  nickname: string;

  @pattern("^[A-Z]{2}-\\d{4}$")
  reference: string;

  @format("email")
  contact: string;

  @format("url")
  homepage: string;

  @minValue(1)
  @maxValue(5)
  rating: int32;

  @minValue(0)
  price: float64;

  @maxLength(3)
  code?: string;
}

// A property must be able to narrow the constraints of its own scalar type.
model NarrowedProperty {
  @minLength(4)
  @maxLength(10)
  label: ShortId;
}

// Route matching must pick the most specific route, not the first that
// matches. A pattern tolerates a base path, so `POST /items` also matches
// `/orders/order-1/items`, and `POST /orders/{orderId}` also matches
// `/orders/draft`. Each pair carries a different body, so picking the wrong
// route rejects a valid request.
model OrderItem {
  sku: string;
  quantity: int32;
}

model OrderDraft {
  note: string;
}

model CatalogItem {
  sku: string;
  label: string;
}

@service(#{ title: "Catalog Service" })
@route("/items")
namespace Catalog {
  @post
  op create(@body item: CatalogItem): CatalogItem;
}

@service(#{ title: "Order Service" })
@route("/orders")
namespace Orders {
  @route("/{orderId}/items")
  @post
  op addItem(@path orderId: string, @body item: OrderItem): OrderItem;

  @route("/{orderId}")
  @post
  op annotate(@path orderId: string, @body item: OrderItem): OrderItem;

  @route("/draft")
  @post
  op createDraft(@body draft: OrderDraft): OrderDraft;
}

// A declared `union` is not emitted as a schema of its own — every reference
// inlines the variant schemas. Model variants must still be tracked as
// topological-sort dependencies of the model that references the union.
model Collar {
  material: string;
  sizeCm: int32;
}

model Microchip {
  chipId: string;
  registry: string;
}

union PetTag {
  collar: Collar,
  microchip: Microchip,
}

union FeedingSchedule {
  daily: "daily",
  weekly: "weekly",
}

union OptionalCollar {
  collar: Collar,
  none: null,
}

model TaggedPet {
  petId: string;
  tag: PetTag;
  feeding: FeedingSchedule;
  spare: OptionalCollar;
}

// PUT resolves `Visibility.Create | Visibility.Update`, a bitmask neither POST
// (Create) nor PATCH (Update) produces: the body keeps create-only *and*
// update-only properties, and leaves required properties required.
model Kennel {
  @visibility(Lifecycle.Read)
  kennelId: string;

  @visibility(Lifecycle.Create)
  registrationCode: string;

  @visibility(Lifecycle.Update)
  supersedesKennelId: string;

  name: string;
  capacity: int32;
}

namespace Widgets {
  @route("/kennels")
  @post
  op createKennel(@body kennel: Kennel): Kennel;

  @route("/kennels/{kennelId}")
  @put
  op replaceKennel(@path kennelId: string, @body kennel: Kennel): Kennel;

  @route("/kennels/{kennelId}")
  @patch
  op updateKennel(@path kennelId: string, @body kennel: Kennel): Kennel;

  @route("/pets")
  @put
  op replacePet(@body pet: TaggedPet): TaggedPet;
}

// Two namespaces declaring the same model name. Each declaration gets its own
// namespace-qualified schema, and a reference resolves to the declaration in
// scope rather than to whichever one was collected last. The enums collide the
// same way, and `Shelter.Shelf` shares a name with nothing, so it keeps the
// bare name even though its namespace has a collision in it.
namespace Shelter {
  enum Size {
    Small,
    Large,
  }

  model Pet {
    petId: string;
    barks: boolean;
    size: Size;
  }

  model Adoption {
    pet: Pet;
  }

  model Shelf {
    label: string;
  }
}

namespace Aviary {
  enum Size {
    Tiny,
    Huge,
  }

  model Pet {
    petId: string;
    wingspan: float64;
    size: Size;
  }

  model Adoption {
    pet: Pet;
  }
}

model BoundedArray {
  @minItems(1)
  @maxItems(2)
  values: string[];

  @minItems(1)
  @maxItems(3)
  labels?: string[];
}

model Crate {
  @visibility(Lifecycle.Read)
  crateId: string;

  label: string;
}

model BoundedCrates {
  @maxItems(2)
  crates: Crate[];
}

namespace Widgets {
  @route("/bounded")
  @post
  op createBounded(@body payload: BoundedArray): BoundedArray;

  @route("/bounded-crates")
  @post
  op createBoundedCrates(@body payload: BoundedCrates): BoundedCrates;
}

enum RuleMatch {
  Is: "Is",
  Contains: "Contains",
}

model AllOfTest {
  test: "allof";
  tests: RuleTest[];
}

model AnyOfTest {
  test: "anyof";
  tests: RuleTest[];
}

model NotTest {
  test: "not";
  operand: RuleTest;
}

model HeaderTest {
  test: "header";
  match: RuleMatch;
  key: string;
}

model WordsTest {
  test: "hasWords";
  words: string[];
}

union RuleTest {
  allof: AllOfTest,
  anyof: AnyOfTest,
  not: NotTest,
  header: HeaderTest,
  hasWords: WordsTest,
}

model RuleV1 {
  version: 1;
  test: RuleTest;
}

model TreeNode {
  label: string;
  children: TreeNode[];
  parent?: TreeNode;
}

@minValue(1)
@maxValue(4)
@TypeSpec.OpenAPI.extension("x-bound-names", #["Minimum", "Current"])
scalar ManifestVersion extends int32;

@maxItems(2)
model Keywords is string[];

@TypeSpec.OpenAPI.extension("maxProperties", 2)
model Labels is Record<Keywords>;

@TypeSpec.OpenAPI.extension("additionalProperties", false)
@TypeSpec.OpenAPI.extension("minProperties", 1)
model ManifestPatch {
  title?: string;
  size?: int32;
}

model Manifest {
  version: ManifestVersion;
  labels: Labels;
  bytes: int64;

  @maxItems(1)
  sizes?: int32[] | null;

  patch: ManifestPatch;
}

model Forest is Record<Branch>;

model Branch {
  children: Forest;
}
