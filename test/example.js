import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	createValidationMiddleware,
	findOperation,
	operations,
	validationMiddleware,
} from "../build/zod-schemas/middleware.js";
import * as Schemas from "../build/zod-schemas/schemas.ts";

const validConstrained = {
	id: "0123456789012345678901234",
	externalId: crypto.randomUUID(),
	nickname: "ada",
	reference: "AB-1234",
	contact: "ada@example.com",
	homepage: "https://example.com",
	rating: 4,
	price: 19.99,
};

describe("zod schema smoke tests", () => {
	it("parses a valid user", () => {
		const validUser = {
			id: "123",
			name: "John Doe",
			email: "john@example.com",
			age: 30,
			isActive: true,
			status: "Active",
			priority: "high",
		};

		const result = Schemas.UserSchema.parse(validUser);

		assert.equal(result.id, "123");
		assert.equal(result.email, "john@example.com");
	});

	it("rejects a user missing required fields", () => {
		const invalidUser = {
			id: "123",
			name: "Jane Doe",
			isActive: true,
			status: "Active",
			priority: "low",
		};

		assert.throws(() => Schemas.UserSchema.parse(invalidUser));
	});

	it("rejects a user with wrong types", () => {
		const invalidUser = {
			id: "123",
			name: "Jane Doe",
			email: "jane@example.com",
			age: "thirty",
			isActive: true,
			status: "Active",
			priority: "low",
		};

		assert.throws(() => Schemas.UserSchema.parse(invalidUser));
	});

	it("parses a valid post with arrays and metadata", () => {
		const validPost = {
			id: "post-1",
			title: "Introduction to TypeSpec",
			content: "TypeSpec is a language for defining APIs...",
			authorId: "123",
			tags: ["typespec", "api", "tutorial"],
			metadata: { category: "tutorial", difficulty: "beginner" },
			published: true,
			createdAt: new Date().toISOString(),
		};

		const result = Schemas.PostSchema.parse(validPost);

		assert.equal(result.id, "post-1");
		assert.equal(result.metadata.category, "tutorial");
	});

	it("parses a minimal profile with optional fields omitted", () => {
		const minimalProfile = {
			userId: "123",
			address: {
				street: "123 Main St",
				city: "Springfield",
				zipCode: "12345",
				country: "USA",
			},
			socialLinks: ["https://twitter.com/johndoe"],
		};

		const result = Schemas.ProfileSchema.parse(minimalProfile);

		assert.equal(result.userId, "123");
		assert.equal(result.address.city, "Springfield");
	});

	it("validates enum values", () => {
		assert.equal(Schemas.StatusSchema.parse("Active"), "Active");
		assert.equal(Schemas.PrioritySchema.parse("low"), "low");
		assert.equal(Schemas.RevisionSchema.parse(1), 1);
		assert.throws(() => Schemas.StatusSchema.parse("Unknown"));
	});

	it("parses user list derived from generic template", () => {
		const userList = {
			continuationToken: "next",
			items: [
				{
					id: "123",
					name: "John Doe",
					email: "john@example.com",
					isActive: true,
					status: "Active",
					priority: "high",
				},
			],
		};

		const result = Schemas.UserListSchema.parse(userList);
		assert.equal(result.items.length, 1);
		assert.equal(result.items[0].id, "123");
	});

	it("parses lifecycle create params", () => {
		const createPayload = {
			name: "Widget",
			price: 19.99,
			inStock: true,
			attributes: [
				{
					key: "color",
					value: "red",
				},
			],
			productId: "ignore-me",
			createdAt: 1700000000,
		};

		const result = Schemas.ProductCreateParamsSchema.parse(createPayload);
		assert.equal(result.attributes[0].key, "color");
		assert.equal("productId" in result, false);
		assert.equal("createdAt" in result, false);
	});

	it("parses lifecycle update params", () => {
		const updatePayload = {
			name: "Updated Widget",
		};

		const result = Schemas.ProductUpdateParamsSchema.parse(updatePayload);
		assert.deepEqual(result, {});
	});

	it("parses full product schema", () => {
		const product = {
			productId: "product-1",
			name: "Widget",
			price: 19.99,
			inStock: true,
			attributes: [
				{
					attributeId: "attr-1",
					productId: "product-1",
					key: "color",
					value: "red",
				},
			],
			createdAt: 1700000000,
			updatedAt: 1700001000,
		};

		const result = Schemas.ProductSchema.parse(product);
		assert.equal(result.productId, "product-1");
		assert.equal(result.attributes[0].attributeId, "attr-1");
	});

	it("parses product attribute create params", () => {
		const createPayload = {
			key: "size",
			value: "large",
			attributeId: "ignore-me",
			productId: "ignore-me",
		};

		const result =
			Schemas.ProductAttributeCreateParamsSchema.parse(createPayload);
		assert.equal(result.key, "size");
		assert.equal("attributeId" in result, false);
		assert.equal("productId" in result, false);
	});

	it("parses product attribute update params", () => {
		const updatePayload = {
			value: "large",
			attributeId: "ignore-me",
			productId: "ignore-me",
		};

		const result =
			Schemas.ProductAttributeUpdateParamsSchema.parse(updatePayload);
		assert.equal("attributeId" in result, false);
		assert.equal("productId" in result, false);
		if ("value" in result) {
			assert.equal(result.value, "large");
		}
	});

	it("parses anonymous object fields", () => {
		const upload = {
			item: {
				id: "item-1",
				name: "Widget",
			},
			urls: {
				s3: "https://s3.example.com/item-1",
			},
		};

		const result = Schemas.ItemUploadSchema.parse(upload);
		assert.equal(result.item.name, "Widget");
		assert.equal(result.urls.s3, "https://s3.example.com/item-1");
	});

	it("parses complex anonymous objects", () => {
		const complex = {
			metadata: {
				author: "Ada",
				tags: ["release", "notes"],
				settings: {
					visibility: "public",
					downloadable: true,
				},
			},
		};

		const result = Schemas.ComplexUploadSchema.parse(complex);
		assert.equal(result.metadata.settings.visibility, "public");
		assert.equal(result.metadata.tags.length, 2);
	});

	it("accepts empty anonymous object schema", () => {
		const result = Schemas.EmptyObjectTestSchema.parse({ emptyData: {} });
		assert.deepEqual(result.emptyData, {});
	});

	it("parses quoted and reserved identifiers", () => {
		const invalidIdentifiers = {
			"kebab-case": "value",
			"with space": "value",
			"123numeric": "value",
			"special@char": "value",
			normalKey: "value",
		};

		const reservedWords = {
			class: "value",
			const: "value",
			return: "value",
			function: "value",
			normalProp: "value",
		};

		const invalidIdentifiersResult =
			Schemas.InvalidIdentifiersSchema.parse(invalidIdentifiers);
		const reservedWordsResult =
			Schemas.ReservedWordsSchema.parse(reservedWords);

		assert.equal(invalidIdentifiersResult["kebab-case"], "value");
		assert.equal(reservedWordsResult.class, "value");
	});

	it("parses invalid identifiers inside anonymous objects", () => {
		const payload = {
			data: {
				"kebab-case": "value",
				"another-kebab": 42,
				validKey: true,
			},
		};

		const result = Schemas.AnonymousWithInvalidKeysSchema.parse(payload);
		assert.equal(result.data["another-kebab"], 42);
		assert.equal(result.data.validKey, true);
	});

	it("does not emit generic template schemas", () => {
		assert.equal("ResultListSchema" in Schemas, false);
	});

	it("enforces URL shape for the url scalar", () => {
		const valid = Schemas.WebsiteSchema.parse({
			homepage: "https://example.com",
		});
		assert.equal(valid.homepage, "https://example.com");

		assert.throws(() => Schemas.WebsiteSchema.parse({ homepage: "not-a-url" }));
	});

	it("enforces URL shape for a derived scalar that extends url", () => {
		const valid = Schemas.SecureLinkSchema.parse({
			target: "https://example.com/x",
		});
		assert.equal(valid.target, "https://example.com/x");

		assert.throws(() => Schemas.SecureLinkSchema.parse({ target: "nope" }));
	});

	it("emits inherited properties from a base model", () => {
		const goodDog = {
			animalId: "dog-1",
			legs: 4,
			status: "goodBoy",
			breed: "Labrador",
		};

		// A `Dog extends Animal` schema must accept all inherited base properties.
		const result = Schemas.DogSchema.parse(goodDog);
		assert.equal(result.animalId, "dog-1");
		assert.equal(result.breed, "Labrador");

		// Dropping an inherited base property must fail validation, proving the
		// inherited property survived into the generated schema.
		const missingInherited = { status: "goodBoy", breed: "Labrador" };
		assert.throws(() => Schemas.DogSchema.parse(missingInherited));

		// The subclass override must win on a name collision: `status` is
		// narrowed to the literal "goodBoy", so the base's plain string must
		// be rejected.
		const overridden = { ...goodDog, status: "anything" };
		assert.throws(() => Schemas.DogSchema.parse(overridden));
	});

	it("enforces scalar-level length constraints on every property using the scalar", () => {
		const tooLong = { ...validConstrained, id: crypto.randomUUID() };
		assert.equal(tooLong.id.length, 36);
		assert.throws(() => Schemas.ConstrainedSchema.parse(tooLong));

		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({ ...validConstrained, id: "short" }),
		);
		assert.equal(
			Schemas.ConstrainedSchema.parse(validConstrained).id,
			validConstrained.id,
		);
	});

	it("enforces property-level length constraints", () => {
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({ ...validConstrained, nickname: "a" }),
		);
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({
				...validConstrained,
				nickname: "nine char",
			}),
		);
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({ ...validConstrained, code: "toolong" }),
		);
	});

	it("enforces the pattern as a regex", () => {
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({
				...validConstrained,
				reference: "ab-1234",
			}),
		);
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({
				...validConstrained,
				reference: "AB-12",
			}),
		);
	});

	it("maps formats to zod natives", () => {
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({
				...validConstrained,
				externalId: "not-a-uuid",
			}),
		);
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({
				...validConstrained,
				contact: "not-an-email",
			}),
		);
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({
				...validConstrained,
				homepage: "not-a-url",
			}),
		);
	});

	it("enforces numeric value bounds", () => {
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({ ...validConstrained, rating: 0 }),
		);
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({ ...validConstrained, rating: 6 }),
		);
		assert.throws(() =>
			Schemas.ConstrainedSchema.parse({ ...validConstrained, price: -1 }),
		);
	});

	it("lets a property narrow the constraints of its scalar type", () => {
		const result = Schemas.NarrowedPropertySchema.parse({ label: "abcdef" });
		assert.equal(result.label, "abcdef");

		assert.throws(() => Schemas.NarrowedPropertySchema.parse({ label: "abc" }));
		assert.throws(() =>
			Schemas.NarrowedPropertySchema.parse({ label: "abcdefghijk" }),
		);
	});

	it("tracks a model-typed property inherited from a base model as a dependency", () => {
		// A successful import of the schemas module already proves the
		// topological sort placed NestedTargetSchema before TopSubSchema
		// (otherwise this file would fail to load with a ReferenceError).
		const result = Schemas.TopSubSchema.parse({
			ref: { label: "hello" },
			ownField: "value",
		});
		assert.equal(result.ref.label, "hello");
		assert.throws(() => Schemas.TopSubSchema.parse({ ownField: "value" }));
	});

	it("inlines a declared union at every reference", () => {
		assert.equal("PetTagSchema" in Schemas, false);
		assert.equal("FeedingScheduleSchema" in Schemas, false);

		const collared = Schemas.TaggedPetSchema.parse({
			petId: "pet-1",
			tag: { material: "leather", sizeCm: 40 },
			feeding: "daily",
			spare: null,
		});
		assert.equal(collared.tag.material, "leather");
		assert.equal(collared.spare, null);

		const chipped = Schemas.TaggedPetSchema.parse({
			petId: "pet-2",
			tag: { chipId: "chip-1", registry: "eu" },
			feeding: "weekly",
			spare: { material: "nylon", sizeCm: 30 },
		});
		assert.equal(chipped.tag.chipId, "chip-1");
		assert.equal(chipped.spare.sizeCm, 30);

		assert.throws(() =>
			Schemas.TaggedPetSchema.parse({ ...chipped, feeding: "hourly" }),
		);
		assert.throws(() =>
			Schemas.TaggedPetSchema.parse({
				...chipped,
				tag: { material: "leather" },
			}),
		);
	});

	it("keeps a null union variant from widening the union", () => {
		// A `null` variant emitted as z.unknown() would make every value valid.
		assert.throws(() =>
			Schemas.TaggedPetSchema.parse({
				petId: "pet-3",
				tag: { chipId: "chip-1", registry: "eu" },
				feeding: "daily",
				spare: 42,
			}),
		);
	});

	it("emits a namespace-qualified schema per colliding declaration", () => {
		assert.equal(Schemas.PetSchema, undefined);
		assert.equal(Schemas.SizeSchema, undefined);

		const shelterPet = Schemas.ShelterPetSchema.parse({
			petId: "pet-1",
			barks: true,
			size: "Large",
		});
		const aviaryPet = Schemas.AviaryPetSchema.parse({
			petId: "pet-2",
			wingspan: 1.4,
			size: "Huge",
		});

		assert.equal(shelterPet.barks, true);
		assert.equal(aviaryPet.wingspan, 1.4);
		assert.throws(() =>
			Schemas.ShelterPetSchema.parse({
				petId: "pet-2",
				wingspan: 1.4,
				size: "Huge",
			}),
		);
		assert.throws(() =>
			Schemas.AviaryPetSchema.parse({
				petId: "pet-1",
				barks: true,
				size: "Large",
			}),
		);
		assert.throws(() => Schemas.ShelterSizeSchema.parse("Tiny"));
		assert.throws(() => Schemas.AviarySizeSchema.parse("Large"));
	});

	it("resolves a reference to the declaration in its own namespace", () => {
		const shelterAdoption = Schemas.ShelterAdoptionSchema.parse({
			pet: { petId: "pet-1", barks: false, size: "Small" },
		});
		const aviaryAdoption = Schemas.AviaryAdoptionSchema.parse({
			pet: { petId: "pet-2", wingspan: 0.3, size: "Tiny" },
		});

		assert.equal(shelterAdoption.pet.barks, false);
		assert.equal(aviaryAdoption.pet.wingspan, 0.3);
		assert.throws(() =>
			Schemas.ShelterAdoptionSchema.parse({
				pet: { petId: "pet-2", wingspan: 0.3, size: "Tiny" },
			}),
		);
	});

	it("pins an enum member property to its literal value", () => {
		const parsed = Schemas.ShapeListSchema.parse({
			items: [
				{ kind: "A", a: "x" },
				{ kind: "B", b: "y" },
			],
		});
		assert.deepEqual(parsed.items, [
			{ kind: "A", a: "x" },
			{ kind: "B", b: "y" },
		]);
		assert.throws(() =>
			Schemas.ShapeListSchema.parse({ items: [{ kind: "B", a: "x" }] }),
		);
		assert.throws(() => Schemas.AlphaSchema.parse({ a: "x" }));
	});

	it("rejects a missing or unknown discriminator on a discriminated union", () => {
		for (const item of [{ a: "x" }, { kind: "C", a: "x" }]) {
			const result = Schemas.ShapeListSchema.safeParse({ items: [item] });
			assert.equal(result.success, false);
			// zod 3 reports invalid_union_discriminator, zod 4 invalid_union.
			assert.match(
				result.error.issues[0].code,
				/^invalid_union(_discriminator)?$/,
			);
			assert.deepEqual(result.error.issues[0].path, ["items", 0, "kind"]);
		}
	});

	it("leaves a name that collides with nothing unqualified", () => {
		assert.equal(Schemas.ShelterShelfSchema, undefined);
		assert.equal(Schemas.ShelfSchema.parse({ label: "top" }).label, "top");
	});
});

const BASE_PATH = "https://api.example.com/v1";

function request(method, path, body) {
	return {
		url: `${BASE_PATH}${path}`,
		init: {
			method,
			headers: { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		},
	};
}

describe("request validation middleware smoke tests", () => {
	it("maps every operation to a method and a path matcher", () => {
		const create = findOperation("POST", `${BASE_PATH}/widgets`);
		const update = findOperation("PATCH", `${BASE_PATH}/widgets/widget-1`);
		const list = findOperation("get", `${BASE_PATH}/widgets?status=Active`);

		assert.equal(operations.length, 17);
		assert.equal(create.operationId, "Widgets_create");
		assert.equal(update.operationId, "Widgets_update");
		assert.equal(list.operationId, "Widgets_list");
		assert.equal(findOperation("POST", `${BASE_PATH}/gadgets`), undefined);
		assert.equal(
			list.parameters.query.parse({ status: "Active" }).status,
			"Active",
		);
		assert.deepEqual(update.pathParameterNames, ["widgetId"]);
	});

	it("omits read-only properties from the create body schema", () => {
		const create = findOperation("POST", `${BASE_PATH}/widgets`);

		assert.equal(
			"widgetId" in
				create.body.parse({
					widgetId: "widget-1",
					name: "Widget",
					quantity: 1,
				}),
			false,
		);
	});

	it("passes a valid body through untouched", async () => {
		const context = request("POST", "/widgets", {
			name: "Widget",
			quantity: 2,
		});
		const body = context.init.body;

		assert.equal(await validationMiddleware.pre(context), undefined);
		assert.equal(context.init.body, body);
	});

	it("rejects an invalid body before the request is sent", async () => {
		const context = request("POST", "/widgets", { name: "Widget" });

		await assert.rejects(
			() => validationMiddleware.pre(context),
			(error) => {
				assert.equal(error.name, "RequestValidationError");
				assert.equal(error.operationId, "Widgets_create");
				assert.equal(
					error.issues.some((issue) => issue.path.join(".") === "quantity"),
					true,
				);
				assert.equal(error.error.issues.length, error.issues.length);
				return true;
			},
		);
	});

	it("rejects a body that is not valid json", async () => {
		const context = request("POST", "/widgets");
		context.init.body = "not json";

		await assert.rejects(() => validationMiddleware.pre(context), {
			name: "RequestValidationError",
		});
	});

	it("validates a body that references a named schema", async () => {
		const valid = request("POST", "/widgets/products", {
			name: "Widget",
			price: 9.99,
			inStock: true,
			attributes: [{ key: "color", value: "red" }],
		});
		const invalid = request("POST", "/widgets/products", {
			name: "Widget",
			price: "free",
			inStock: true,
			attributes: [],
		});

		assert.equal(await validationMiddleware.pre(valid), undefined);
		await assert.rejects(() => validationMiddleware.pre(invalid), {
			name: "RequestValidationError",
		});
	});

	it("rejects a body that violates a constraint before the request is sent", async () => {
		const valid = request("POST", "/widgets/constrained", validConstrained);
		const tooLongId = request("POST", "/widgets/constrained", {
			...validConstrained,
			id: crypto.randomUUID(),
		});
		const outOfRange = request("POST", "/widgets/constrained", {
			...validConstrained,
			rating: 9,
		});

		assert.equal(await validationMiddleware.pre(valid), undefined);
		await assert.rejects(
			() => validationMiddleware.pre(tooLongId),
			(error) => {
				assert.equal(error.name, "RequestValidationError");
				assert.equal(error.operationId, "Widgets_createConstrained");
				assert.equal(
					error.issues.some((issue) => issue.path.join(".") === "id"),
					true,
				);
				return true;
			},
		);
		await assert.rejects(() => validationMiddleware.pre(outOfRange), {
			name: "RequestValidationError",
		});
	});

	it("bounds a request body array whose element type varies by visibility", async () => {
		const crate = { label: "crate" };
		const valid = request("POST", "/widgets/bounded-crates", {
			crates: [crate, crate],
		});
		const tooMany = request("POST", "/widgets/bounded-crates", {
			crates: [crate, crate, crate],
		});

		assert.equal(await validationMiddleware.pre(valid), undefined);
		await assert.rejects(
			() => validationMiddleware.pre(tooMany),
			(error) => {
				assert.equal(error.name, "RequestValidationError");
				assert.equal(error.operationId, "Widgets_createBoundedCrates");
				assert.equal(
					error.issues.some((issue) => issue.path.join(".") === "crates"),
					true,
				);
				return true;
			},
		);
	});

	it("ignores requests it has no schema for", async () => {
		const unmapped = request("POST", "/gadgets", { name: 1 });
		const withoutBody = request("GET", "/widgets");
		const nonJson = request("POST", "/widgets", { name: "Widget" });
		nonJson.init.headers = { "Content-Type": "text/plain" };

		assert.equal(await validationMiddleware.pre(unmapped), undefined);
		assert.equal(await validationMiddleware.pre(withoutBody), undefined);
		assert.equal(await validationMiddleware.pre(nonJson), undefined);
	});

	it("keeps create-only and update-only properties in a PUT body", () => {
		const create = findOperation("POST", `${BASE_PATH}/widgets/kennels`);
		const replace = findOperation(
			"PUT",
			`${BASE_PATH}/widgets/kennels/kennel-1`,
		);
		const update = findOperation(
			"PATCH",
			`${BASE_PATH}/widgets/kennels/kennel-1`,
		);

		const full = {
			kennelId: "kennel-1",
			registrationCode: "reg-1",
			supersedesKennelId: "kennel-0",
			name: "Sunny Kennel",
			capacity: 12,
		};

		assert.deepEqual(create.body.parse(full), {
			registrationCode: "reg-1",
			name: "Sunny Kennel",
			capacity: 12,
		});
		assert.deepEqual(update.body.parse(full), {
			supersedesKennelId: "kennel-0",
			name: "Sunny Kennel",
			capacity: 12,
		});
		assert.deepEqual(replace.body.parse(full), {
			registrationCode: "reg-1",
			supersedesKennelId: "kennel-0",
			name: "Sunny Kennel",
			capacity: 12,
		});

		// PUT resolves Create|Update, so dropping either half fails, and neither
		// half is made optional the way a merge-patch body would be.
		assert.throws(() =>
			replace.body.parse({ ...full, registrationCode: undefined }),
		);
		assert.throws(() =>
			replace.body.parse({ ...full, supersedesKennelId: undefined }),
		);
	});

	it("validates a PUT body before the request is sent", async () => {
		const valid = request("PUT", "/widgets/kennels/kennel-1", {
			registrationCode: "reg-1",
			supersedesKennelId: "kennel-0",
			name: "Sunny Kennel",
			capacity: 12,
		});
		const missingCreateOnly = request("PUT", "/widgets/kennels/kennel-1", {
			supersedesKennelId: "kennel-0",
			name: "Sunny Kennel",
			capacity: 12,
		});

		assert.equal(await validationMiddleware.pre(valid), undefined);
		await assert.rejects(
			() => validationMiddleware.pre(missingCreateOnly),
			(error) => {
				assert.equal(error.operationId, "Widgets_replaceKennel");
				assert.equal(
					error.issues.some(
						(issue) => issue.path.join(".") === "registrationCode",
					),
					true,
				);
				return true;
			},
		);
	});

	it("validates a body typed as a declared union", async () => {
		const valid = request("PUT", "/widgets/pets", {
			petId: "pet-1",
			tag: { chipId: "chip-1", registry: "eu" },
			feeding: "daily",
			spare: null,
		});
		const invalid = request("PUT", "/widgets/pets", {
			petId: "pet-1",
			tag: { chipId: "chip-1", registry: "eu" },
			feeding: "daily",
			spare: 42,
		});

		assert.equal(await validationMiddleware.pre(valid), undefined);
		await assert.rejects(() => validationMiddleware.pre(invalid), {
			name: "RequestValidationError",
		});
	});

	it("skips validation when the opt-out flag is set", async () => {
		const context = request("POST", "/widgets", { name: "Widget" });

		assert.equal(
			await createValidationMiddleware({ validate: false }).pre(context),
			undefined,
		);
		await assert.rejects(() => createValidationMiddleware().pre(context));
	});
});

describe("route specificity smoke tests", () => {
	it("prefers a literal segment over a parameter segment", () => {
		assert.equal(
			findOperation("POST", `${BASE_PATH}/orders/draft`).operationId,
			"Orders_createDraft",
		);
		assert.equal(
			findOperation("POST", `${BASE_PATH}/orders/order-1`).operationId,
			"Orders_annotate",
		);
	});

	it("prefers the longer path when a shorter route also matches", () => {
		assert.equal(
			findOperation("POST", `${BASE_PATH}/orders/order-1/items`).operationId,
			"Orders_addItem",
		);
		assert.equal(
			findOperation("POST", `${BASE_PATH}/items`).operationId,
			"Catalog_create",
		);
	});

	it("validates the body of the route it picked", async () => {
		const item = request("POST", "/orders/order-1/items", {
			sku: "sku-1",
			quantity: 2,
		});
		const draft = request("POST", "/orders/draft", { note: "hold until paid" });
		const invalid = request("POST", "/orders/order-1/items", { sku: "sku-1" });

		assert.equal(await validationMiddleware.pre(item), undefined);
		assert.equal(await validationMiddleware.pre(draft), undefined);
		await assert.rejects(
			() => validationMiddleware.pre(invalid),
			(error) => {
				assert.equal(error.operationId, "Orders_addItem");
				assert.equal(
					error.issues.some((issue) => issue.path.join(".") === "quantity"),
					true,
				);
				return true;
			},
		);
	});
});

describe("array constraint smoke tests", () => {
	it("rejects arrays with more than maxItems", () => {
		assert.deepEqual(
			Schemas.BoundedArraySchema.parse({ values: ["one", "two"] }),
			{ values: ["one", "two"] },
		);
		assert.throws(() =>
			Schemas.BoundedArraySchema.parse({ values: ["one", "two", "three"] }),
		);
	});

	it("rejects arrays with fewer than minItems", () => {
		assert.throws(() => Schemas.BoundedArraySchema.parse({ values: [] }));
	});

	it("bounds an optional array before marking it optional", () => {
		const source = readFileSync(
			new URL("../build/zod-schemas/schemas.ts", import.meta.url),
			"utf8",
		);

		assert.match(
			source,
			/labels: z\.array\(z\.string\(\)\)\.min\(1\)\.max\(3\)\.optional\(\)$/m,
		);
		assert.deepEqual(Schemas.BoundedArraySchema.parse({ values: ["one"] }), {
			values: ["one"],
		});
		for (const labels of [["a"], ["a", "b", "c"]]) {
			assert.deepEqual(
				Schemas.BoundedArraySchema.parse({ values: ["one"], labels }),
				{ values: ["one"], labels },
			);
		}
		assert.throws(() =>
			Schemas.BoundedArraySchema.parse({ values: ["one"], labels: [] }),
		);
		assert.throws(() =>
			Schemas.BoundedArraySchema.parse({
				values: ["one"],
				labels: ["a", "b", "c", "d"],
			}),
		);
	});

	it("rejects a request body array outside its item bounds", async () => {
		const valid = request("POST", "/widgets/bounded", { values: ["one"] });
		const empty = request("POST", "/widgets/bounded", { values: [] });
		const tooMany = request("POST", "/widgets/bounded", {
			values: ["one", "two", "three"],
		});

		assert.equal(await validationMiddleware.pre(valid), undefined);
		for (const context of [empty, tooMany]) {
			await assert.rejects(
				() => validationMiddleware.pre(context),
				(error) => {
					assert.equal(error.operationId, "Widgets_createBounded");
					assert.equal(
						error.issues.some((issue) => issue.path.join(".") === "values"),
						true,
					);
					return true;
				},
			);
		}
	});
});

describe("recursive schemas", () => {
	const rule = {
		version: 1,
		test: {
			test: "allof",
			tests: [
				{ test: "header", match: "Is", key: "ada@example.com" },
				{
					test: "not",
					operand: {
						test: "anyof",
						tests: [
							{ test: "hasWords", words: ["invoice"] },
							{
								test: "not",
								operand: { test: "header", match: "Contains", key: "x" },
							},
						],
					},
				},
			],
		},
	};

	it("parses a rule nested through every recursive variant", () => {
		assert.deepEqual(Schemas.RuleV1Schema.parse(rule), rule);
	});

	it("rejects an invalid leaf deep inside the tree", () => {
		const invalid = structuredClone(rule);
		invalid.test.tests[1].operand.tests[1].operand.match = "Regex";
		assert.equal(Schemas.RuleV1Schema.safeParse(invalid).success, false);
	});

	it("parses a self-referencing model", () => {
		const tree = {
			label: "root",
			children: [{ label: "leaf", children: [] }],
		};
		assert.deepEqual(Schemas.TreeNodeSchema.parse(tree), tree);
		assert.equal(
			Schemas.TreeNodeSchema.safeParse({ label: "root", children: [{}] })
				.success,
			false,
		);
	});
});

describe("collection, closed model and integer constraints", () => {
	const manifest = {
		version: Schemas.ManifestVersion.Current,
		labels: { color: ["red", "blue"], size: [] },
		bytes: 1700000000000000000,
		sizes: [1],
		patch: { title: "crate" },
	};

	it("accepts values on the bounds", () => {
		assert.deepEqual(Schemas.ManifestSchema.parse(manifest), manifest);
		assert.equal(
			Schemas.ManifestSchema.safeParse({ ...manifest, sizes: null }).success,
			true,
		);
	});

	const invalid = {
		"a fractional version": { version: 1.5 },
		"a fractional int64": { bytes: 1.5 },
		"a version above its bound": {
			version: Schemas.ManifestVersion.Current + 1,
		},
		"too many map entries": { labels: { a: [], b: [], c: [] } },
		"too many items inside a map": { labels: { a: ["1", "2", "3"] } },
		"too many items in a nullable array": { sizes: [1, 2] },
		"an unknown property on a closed model": {
			patch: { title: "crate", colour: "red" },
		},
		"a closed model below its property count": { patch: {} },
	};

	for (const [label, override] of Object.entries(invalid)) {
		it(`rejects ${label}`, () => {
			assert.equal(
				Schemas.ManifestSchema.safeParse({ ...manifest, ...override }).success,
				false,
			);
		});
	}

	it("parses a map that contains itself", () => {
		const forest = { oak: { children: { twig: { children: {} } } } };
		assert.deepEqual(Schemas.ForestSchema.parse(forest), forest);
		assert.equal(
			Schemas.ForestSchema.safeParse({ oak: { children: { twig: {} } } })
				.success,
			false,
		);
	});
});
