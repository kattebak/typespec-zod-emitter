import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
	Enum,
	Model,
	ModelProperty,
	Namespace,
	Scalar,
	Type,
	Union,
} from "@typespec/compiler";
import { z } from "zod";
import { __test } from "./emitter.js";

type ModelLike = Model & { kind: "Model" };

function dependencyNames(dependencies: Set<Model | Enum>): Set<string> {
	return new Set([...dependencies].map((dependency) => dependency.name));
}

function evaluateSchema(source: string): z.ZodTypeAny {
	const expression = source
		.replace(/^export const \w+ = /, "")
		.replace(/;$/, "");
	return new Function("z", `return ${expression}`)(z);
}

describe("emitter helpers", () => {
	it("escapes string literals so backslashes and quotes survive", () => {
		const seen = "\\Seen";
		const quoted = 'say "hi"';
		const flagEnum = {
			name: "Flag",
			members: new Map([
				["Seen", { name: "Seen", value: seen }],
				["Quoted", { name: "Quoted", value: quoted }],
			]),
		} as unknown as Enum;

		const enumSchema = evaluateSchema(__test.generateEnumSchema(flagEnum));
		assert.equal(enumSchema.parse(seen), seen);
		assert.equal(enumSchema.parse(quoted), quoted);
		assert.equal(enumSchema.safeParse("Seen").success, false);

		const literalSchema = evaluateSchema(
			__test.generateTypeSchema({
				kind: "String",
				value: seen,
			} as unknown as Type),
		);
		assert.equal(literalSchema.parse(seen), seen);
		assert.equal(literalSchema.safeParse("Seen").success, false);

		const key = 'a\\b"c';
		const objectSchema = evaluateSchema(
			`z.object({ ${__test.quotePropertyName(key)}: z.string() })`,
		);
		assert.deepEqual(objectSchema.parse({ [key]: "v" }), { [key]: "v" });
	});

	it("validates identifiers and quotes invalid names", () => {
		assert.equal(__test.isValidJavaScriptIdentifier("validName"), true);
		assert.equal(__test.isValidJavaScriptIdentifier("_valid"), true);
		assert.equal(__test.isValidJavaScriptIdentifier("kebab-case"), false);
		assert.equal(__test.isValidJavaScriptIdentifier("123name"), false);
		assert.equal(__test.isValidJavaScriptIdentifier("class"), false);

		assert.equal(__test.quotePropertyName("validName"), "validName");
		assert.equal(__test.quotePropertyName("kebab-case"), '"kebab-case"');
		assert.equal(__test.quotePropertyName("class"), '"class"');
	});

	it("generates enum schemas", () => {
		const emptyEnum = {
			name: "Empty",
			members: new Map(),
		} as unknown as Enum;

		const mixedEnum = {
			name: "Status",
			members: new Map([
				["Active", { name: "Active" }],
				["Low", { name: "Low", value: "low" }],
				["One", { name: "One", value: 1 }],
			]),
		} as unknown as Enum;

		assert.equal(
			__test.generateEnumSchema(emptyEnum),
			"export const EmptySchema = z.never();",
		);
		assert.equal(
			__test.generateEnumSchema(mixedEnum),
			'export const StatusSchema = z.union([z.literal("Active"), z.literal("low"), z.literal(1)]);',
		);
	});

	it("generates scalar schemas", () => {
		const stringScalar = { name: "string" } as unknown as Scalar;
		const intScalar = { name: "int32" } as unknown as Scalar;
		const utcScalar = { name: "utcDateTime" } as unknown as Scalar;
		const urlScalar = { name: "url" } as unknown as Scalar;
		const bytesScalar = { name: "bytes" } as unknown as Scalar;

		assert.equal(__test.generateScalarSchema(stringScalar), "z.string()");
		assert.equal(__test.generateScalarSchema(intScalar), "z.number().int()");
		assert.equal(
			__test.generateScalarSchema(utcScalar),
			"z.string().datetime()",
		);
		assert.equal(__test.generateScalarSchema(urlScalar), "z.string().url()");
		assert.equal(
			__test.generateScalarSchema(bytesScalar),
			"z.instanceof(Uint8Array)",
		);
	});

	it("generates union schemas", () => {
		const emptyUnion = { variants: new Map() } as unknown as Union;
		const singleUnion = {
			variants: new Map([["a", { type: { kind: "String", value: "a" } }]]),
		} as unknown as Union;
		const multiUnion = {
			variants: new Map([
				["a", { type: { kind: "String", value: "a" } }],
				["b", { type: { kind: "String", value: "b" } }],
			]),
		} as unknown as Union;

		assert.equal(__test.generateUnionSchema(emptyUnion), "z.never()");
		assert.equal(__test.generateUnionSchema(singleUnion), 'z.literal("a")');
		assert.equal(
			__test.generateUnionSchema(multiUnion),
			'z.union([z.literal("a"), z.literal("b")])',
		);
	});

	it("orders models and emits schemas", () => {
		const stringScalar = { kind: "Scalar", name: "string" } as Scalar;
		const modelB: ModelLike = {
			kind: "Model",
			name: "B",
			properties: new Map(),
		} as ModelLike;

		const modelA: ModelLike = {
			kind: "Model",
			name: "A",
			properties: new Map([
				[
					"child",
					{ type: modelB, optional: false } as unknown as ModelProperty,
				],
				[
					"label",
					{ type: stringScalar, optional: false } as unknown as ModelProperty,
				],
			]),
		} as ModelLike;

		const models = [modelA, modelB];
		const modelNameMap = new Map<Model, string>([
			[modelA, "A"],
			[modelB, "B"],
		]);

		const content = __test.generateZodSchemas(
			models,
			[],
			[],
			{},
			"unit-tests",
			"1.0.0",
			modelNameMap,
		);

		const indexOfB = content.indexOf("export const BSchema");
		const indexOfA = content.indexOf("export const ASchema");

		assert.equal(content.includes('import { z } from "zod";'), true);
		assert.equal(content.includes("Package: unit-tests"), true);
		assert.equal(indexOfB < indexOfA, true);
		assert.equal(content.includes("child: BSchema"), true);
	});

	it("renders array and record models", () => {
		const stringScalar = { kind: "Scalar", name: "string" } as Scalar;
		const arrayModel = {
			kind: "Model",
			name: "Array",
			indexer: { value: stringScalar },
		} as unknown as Model;
		const recordModel = {
			kind: "Model",
			name: "Record",
			indexer: { key: { name: "string" }, value: stringScalar },
			properties: new Map(),
		} as unknown as Model;

		assert.equal(
			__test.generateModelTypeSchema(arrayModel),
			"z.array(z.string())",
		);
		assert.equal(
			__test.generateModelTypeSchema(recordModel),
			"z.record(z.string(), z.string())",
		);
	});

	it("renders anonymous object models", () => {
		const stringScalar = { kind: "Scalar", name: "string" } as Scalar;
		const anonymousModel = {
			kind: "Model",
			name: "",
			properties: new Map([
				[
					"kebab-case",
					{ type: stringScalar, optional: false } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		assert.equal(
			__test.generateModelTypeSchema(anonymousModel),
			'z.object({ "kebab-case": z.string() })',
		);
	});

	it("detects template declarations", () => {
		const templateModel = {
			kind: "Model",
			name: "ResultList",
			properties: new Map([
				[
					"items",
					{
						type: {
							kind: "Model",
							name: "Array",
							indexer: { value: { kind: "TemplateParameter" } },
						} as Type,
						optional: false,
					} as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		assert.equal(__test.isTemplateDeclaration(templateModel), true);
	});

	// === generateScalarSchema: additional scalar types ===

	it("generates scalar schema for boolean", () => {
		const scalar = { name: "boolean" } as unknown as Scalar;
		assert.equal(__test.generateScalarSchema(scalar), "z.boolean()");
	});

	it("generates scalar schema for plainDate", () => {
		const scalar = { name: "plainDate" } as unknown as Scalar;
		assert.equal(__test.generateScalarSchema(scalar), "z.string().date()");
	});

	it("generates scalar schema for plainTime", () => {
		const scalar = { name: "plainTime" } as unknown as Scalar;
		assert.equal(__test.generateScalarSchema(scalar), "z.string().time()");
	});

	it("generates scalar schema for offsetDateTime", () => {
		const scalar = { name: "offsetDateTime" } as unknown as Scalar;
		assert.equal(
			__test.generateScalarSchema(scalar),
			"z.string().datetime({ offset: true })",
		);
	});

	it("generates scalar schema for duration", () => {
		const scalar = { name: "duration" } as unknown as Scalar;
		assert.equal(__test.generateScalarSchema(scalar), "z.string()");
	});

	it("generates scalar schema for fractional numeric types", () => {
		for (const name of ["float", "float32", "float64", "decimal", "numeric"]) {
			const scalar = { name } as unknown as Scalar;
			assert.equal(
				__test.generateScalarSchema(scalar),
				"z.number()",
				`expected z.number() for scalar "${name}"`,
			);
		}
	});

	it("rejects only fractions for integers past the safe range", () => {
		for (const name of ["integer", "int64", "uint64"]) {
			const scalar = { name } as unknown as Scalar;
			assert.equal(
				__test.generateScalarSchema(scalar),
				'z.number().refine(Number.isInteger, { message: "must be a whole number" })',
			);
		}
	});

	it("generates scalar schema for integer types", () => {
		for (const name of [
			"int8",
			"int16",
			"uint8",
			"uint16",
			"uint32",
			"safeint",
		]) {
			const scalar = { name } as unknown as Scalar;
			assert.equal(
				__test.generateScalarSchema(scalar),
				"z.number().int()",
				`expected z.number().int() for scalar "${name}"`,
			);
		}
	});

	it("generates scalar schema for unknown/default scalar", () => {
		const scalar = { name: "someCustomScalar" } as unknown as Scalar;
		assert.equal(__test.generateScalarSchema(scalar), "z.unknown()");
	});

	it("does not resolve inherited Object.prototype members as a scalar mapping", () => {
		const scalar = { name: "toString" } as unknown as Scalar;
		assert.equal(__test.generateScalarSchema(scalar), "z.unknown()");
	});

	it("generates scalar schema following baseScalar traversal", () => {
		const baseScalar = { name: "string" } as unknown as Scalar;
		const derivedScalar = {
			name: "MyCustomString",
			baseScalar,
		} as unknown as Scalar;
		assert.equal(__test.generateScalarSchema(derivedScalar), "z.string()");
	});

	it("matches a refined scalar before walking past it to its primitive root", () => {
		const stringScalar = { name: "string" } as unknown as Scalar;
		const urlScalar = {
			name: "url",
			baseScalar: stringScalar,
		} as unknown as Scalar;
		assert.equal(__test.generateScalarSchema(urlScalar), "z.string().url()");
	});

	it("resolves a user-defined scalar to the nearest known ancestor", () => {
		const stringScalar = { name: "string" } as unknown as Scalar;
		const urlScalar = {
			name: "url",
			baseScalar: stringScalar,
		} as unknown as Scalar;
		const httpsUrlScalar = {
			name: "httpsUrl",
			baseScalar: urlScalar,
		} as unknown as Scalar;
		assert.equal(
			__test.generateScalarSchema(httpsUrlScalar),
			"z.string().url()",
		);
	});

	// === generateTypeSchema: additional type kinds ===

	it("generates type schema for Enum reference", () => {
		const enumType = { kind: "Enum", name: "Status" } as unknown as Type;
		assert.equal(__test.generateTypeSchema(enumType), "StatusSchema");
	});

	it("generates literal schemas for enum members", () => {
		const named = { kind: "EnumMember", name: "A" } as unknown as Type;
		const valued = {
			kind: "EnumMember",
			name: "A",
			value: "alpha",
		} as unknown as Type;
		const numeric = {
			kind: "EnumMember",
			name: "One",
			value: 1,
		} as unknown as Type;
		const quoted = {
			kind: "EnumMember",
			name: "Q",
			value: 'say "hi"',
		} as unknown as Type;

		assert.equal(__test.generateTypeSchema(named), 'z.literal("A")');
		assert.equal(__test.generateTypeSchema(valued), 'z.literal("alpha")');
		assert.equal(__test.generateTypeSchema(numeric), "z.literal(1)");
		assert.equal(
			__test.generateTypeSchema(quoted),
			'z.literal("say \\"hi\\"")',
		);
	});

	it("generates type schema for Number literal", () => {
		const numType = { kind: "Number", value: 42 } as unknown as Type;
		assert.equal(__test.generateTypeSchema(numType), "z.literal(42)");
	});

	it("generates type schema for Boolean literal", () => {
		const boolType = { kind: "Boolean", value: true } as unknown as Type;
		assert.equal(__test.generateTypeSchema(boolType), "z.literal(true)");
	});

	it("generates type schema for unknown/default type kind", () => {
		const intrinsicType = { kind: "Intrinsic" } as unknown as Type;
		assert.equal(__test.generateTypeSchema(intrinsicType), "z.unknown()");
	});

	// === generatePropertySchema: optional vs required ===

	it("generates property schema with .optional() for optional property", () => {
		const stringScalar = { kind: "Scalar", name: "string" } as Scalar;
		const prop = {
			type: stringScalar,
			optional: true,
		} as unknown as ModelProperty;
		assert.equal(__test.generatePropertySchema(prop), "z.string().optional()");
	});

	it("generates property schema without .optional() for required property", () => {
		const stringScalar = { kind: "Scalar", name: "string" } as Scalar;
		const prop = {
			type: stringScalar,
			optional: false,
		} as unknown as ModelProperty;
		assert.equal(__test.generatePropertySchema(prop), "z.string()");
	});

	// === generateModelSchema: mixed optional/required and empty model ===

	it("generates model schema with mixed optional and required properties", () => {
		const stringScalar = { kind: "Scalar", name: "string" } as Scalar;
		const intScalar = { kind: "Scalar", name: "int32" } as Scalar;
		const model = {
			kind: "Model",
			name: "User",
			properties: new Map([
				[
					"name",
					{ type: stringScalar, optional: false } as unknown as ModelProperty,
				],
				[
					"age",
					{ type: intScalar, optional: true } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const result = __test.generateModelSchema(model);
		assert.ok(result.includes("name: z.string()"));
		assert.ok(result.includes("age: z.number().int().optional()"));
		assert.ok(result.startsWith("export const UserSchema = z.object("));
	});

	it("generates model schema for empty model", () => {
		const model = {
			kind: "Model",
			name: "Empty",
			properties: new Map(),
		} as unknown as Model;

		assert.equal(
			__test.generateModelSchema(model),
			"export const EmptySchema = z.object({});",
		);
	});

	// === getAllProperties: base-model inheritance ===

	it("collects inherited properties, subclass overriding on name collision", () => {
		const stringScalar = { kind: "Scalar", name: "string" } as Scalar;
		const intScalar = { kind: "Scalar", name: "int32" } as Scalar;
		const literalStatus = { kind: "String", value: "goodBoy" } as Type;

		const baseModel = {
			kind: "Model",
			name: "Animal",
			properties: new Map([
				[
					"legs",
					{ type: intScalar, optional: false } as unknown as ModelProperty,
				],
				[
					"status",
					{ type: stringScalar, optional: false } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const model = {
			kind: "Model",
			name: "Dog",
			baseModel,
			properties: new Map([
				[
					"breed",
					{ type: stringScalar, optional: false } as unknown as ModelProperty,
				],
				[
					"status",
					{ type: literalStatus, optional: false } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const props = __test.getAllProperties(model);
		assert.deepEqual(
			[...props.keys()],
			["legs", "status", "breed"],
			"base properties come first, own properties appended/overridden in place",
		);
		assert.equal(props.get("status")?.type, literalStatus);

		const result = __test.generateModelSchema(model);
		assert.ok(result.includes("legs: z.number().int()"));
		assert.ok(result.includes("breed: z.string()"));
		assert.ok(result.includes('status: z.literal("goodBoy")'));
	});

	// === getModelDependencies ===

	it("gets model dependencies including enum dependency", () => {
		const enumType = { kind: "Enum", name: "Status" } as unknown as Type;
		const model = {
			kind: "Model",
			name: "Order",
			properties: new Map([
				[
					"status",
					{ type: enumType, optional: false } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const deps = dependencyNames(__test.getModelDependencies(model));
		assert.ok(deps.has("Status"));
	});

	it("gets model dependencies inherited from a base model", () => {
		const targetModel = { kind: "Model", name: "Target" } as unknown as Model;
		const stringScalar = { kind: "Scalar", name: "string" } as Scalar;

		const baseModel = {
			kind: "Model",
			name: "Base",
			properties: new Map([
				[
					"ref",
					{ type: targetModel, optional: false } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const subModel = {
			kind: "Model",
			name: "Sub",
			baseModel,
			properties: new Map([
				[
					"ownField",
					{ type: stringScalar, optional: false } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		// Sub's own properties don't reference Target directly — only the
		// inherited `ref` property does. If getModelDependencies only walked
		// model.properties, this dependency would be missed and the
		// topological sort could emit Sub's schema before Target's.
		const deps = dependencyNames(__test.getModelDependencies(subModel));
		assert.ok(deps.has("Target"));
	});

	it("gets model dependencies from union containing model refs", () => {
		const modelRef = {
			kind: "Model",
			name: "Cat",
			indexer: undefined,
		} as unknown as Type;
		const unionType = {
			kind: "Union",
			variants: new Map([["cat", { type: modelRef }]]),
		} as unknown as Type;
		const model = {
			kind: "Model",
			name: "Pet",
			properties: new Map([
				[
					"animal",
					{ type: unionType, optional: false } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const deps = dependencyNames(__test.getModelDependencies(model));
		assert.ok(deps.has("Cat"));
	});

	it("excludes self-reference from model dependencies", () => {
		const model = {
			kind: "Model",
			name: "TreeNode",
			indexer: undefined,
			properties: new Map(),
		} as unknown as Model;
		model.properties.set("child", {
			type: model,
			optional: true,
		} as unknown as ModelProperty);

		const deps = dependencyNames(__test.getModelDependencies(model));
		assert.equal(deps.has("TreeNode"), false);
	});

	it("keeps a same-named model from another namespace as a dependency", () => {
		const otherNamespacePet = {
			kind: "Model",
			name: "Pet",
			indexer: undefined,
			properties: new Map(),
		} as unknown as Model;
		const model = {
			kind: "Model",
			name: "Pet",
			indexer: undefined,
			properties: new Map([
				[
					"companion",
					{
						type: otherNamespacePet,
						optional: false,
					} as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const deps = __test.getModelDependencies(model);
		assert.equal(deps.size, 1);
		assert.equal(deps.has(otherNamespacePet), true);
	});

	it("gets model dependencies from Record indexer value", () => {
		const valueModel = {
			kind: "Model",
			name: "Item",
			indexer: undefined,
		} as unknown as Type;
		const recordType = {
			kind: "Model",
			name: "Record",
			indexer: { key: { name: "string" }, value: valueModel },
		} as unknown as Type;
		const model = {
			kind: "Model",
			name: "Inventory",
			properties: new Map([
				[
					"items",
					{ type: recordType, optional: false } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const deps = dependencyNames(__test.getModelDependencies(model));
		assert.ok(deps.has("Item"));
	});

	it("returns empty dependencies for model with no deps", () => {
		const stringScalar = { kind: "Scalar", name: "string" } as unknown as Type;
		const model = {
			kind: "Model",
			name: "Simple",
			properties: new Map([
				[
					"label",
					{ type: stringScalar, optional: false } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const deps = dependencyNames(__test.getModelDependencies(model));
		assert.equal(deps.size, 0);
	});

	// === topologicalSort ===

	it("handles circular dependencies without infinite loop", () => {
		const modelA = {
			kind: "Model",
			name: "A",
			properties: new Map([
				[
					"b",
					{
						type: {
							kind: "Model",
							name: "B",
							indexer: undefined,
						} as unknown as Type,
						optional: false,
					} as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const modelB = {
			kind: "Model",
			name: "B",
			properties: new Map([
				[
					"a",
					{
						type: {
							kind: "Model",
							name: "A",
							indexer: undefined,
						} as unknown as Type,
						optional: false,
					} as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const sorted = __test.topologicalSort([modelA, modelB]);
		assert.equal(sorted.length, 2);
	});

	it("topological sort includes all models with no dependencies", () => {
		const modelX = {
			kind: "Model",
			name: "X",
			properties: new Map(),
		} as unknown as Model;
		const modelY = {
			kind: "Model",
			name: "Y",
			properties: new Map(),
		} as unknown as Model;

		const sorted = __test.topologicalSort([modelX, modelY]);
		assert.equal(sorted.length, 2);
		const names = sorted.map((m) => m.name);
		assert.ok(names.includes("X"));
		assert.ok(names.includes("Y"));
	});

	it("topological sort skips enum dependencies", () => {
		const model = {
			kind: "Model",
			name: "Order",
			properties: new Map([
				[
					"status",
					{
						type: {
							kind: "Enum",
							name: "Status",
							members: new Map(),
						} as unknown as Type,
						optional: false,
					} as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const sorted = __test.topologicalSort([model]);
		assert.equal(sorted.length, 1);
		assert.equal(sorted[0].name, "Order");
	});

	it("topological sort orders each of two same-named models by identity", () => {
		const kennelPet = {
			kind: "Model",
			name: "Pet",
			indexer: undefined,
			properties: new Map(),
		} as unknown as Model;
		const aviaryPet = {
			kind: "Model",
			name: "Pet",
			indexer: undefined,
			properties: new Map(),
		} as unknown as Model;
		const adoption = {
			kind: "Model",
			name: "Adoption",
			properties: new Map([
				[
					"pet",
					{ type: aviaryPet, optional: false } as unknown as ModelProperty,
				],
			]),
		} as unknown as Model;

		const sorted = __test.topologicalSort([adoption, kennelPet, aviaryPet]);

		assert.equal(sorted.length, 3);
		assert.ok(sorted.indexOf(aviaryPet) < sorted.indexOf(adoption));
	});

	it("orders a cycle after its dependencies and marks only its members cyclic", () => {
		const leaf = {
			kind: "Model",
			name: "Leaf",
			properties: new Map(),
		} as unknown as Model;
		const not = {
			kind: "Model",
			name: "Not",
			properties: new Map(),
		} as unknown as Model;
		const all = {
			kind: "Model",
			name: "All",
			properties: new Map(),
		} as unknown as Model;
		const test = {
			kind: "Union",
			variants: new Map([
				["all", { type: all }],
				["not", { type: not }],
				["leaf", { type: leaf }],
			]),
		} as unknown as Type;
		const list = {
			kind: "Model",
			name: "Array",
			indexer: { key: { name: "integer" }, value: test },
			properties: new Map(),
		} as unknown as Model;
		all.properties.set("tests", {
			type: list,
			optional: false,
		} as unknown as ModelProperty);
		not.properties.set("operand", {
			type: test,
			optional: false,
		} as unknown as ModelProperty);
		const rule = {
			kind: "Model",
			name: "Rule",
			properties: new Map([
				["test", { type: test, optional: false } as unknown as ModelProperty],
			]),
		} as unknown as Model;

		const { sorted, cyclic } = __test.orderSchemas([rule, all, not, leaf]);

		assert.deepEqual(new Set(cyclic), new Set([all, not]));
		assert.equal(sorted.at(-1), rule);
		assert.ok(sorted.indexOf(leaf) < sorted.indexOf(all));
		assert.ok(sorted.indexOf(leaf) < sorted.indexOf(not));
	});

	// === assignSchemaNames ===

	it("keeps declared names when nothing collides", () => {
		const pet = { kind: "Model", name: "Pet" } as unknown as Model;
		const owner = { kind: "Model", name: "Owner" } as unknown as Model;

		const { names, conflicts } = __test.assignSchemaNames([pet, owner]);

		assert.equal(names.get(pet), "Pet");
		assert.equal(names.get(owner), "Owner");
		assert.equal(conflicts.length, 0);
	});

	it("qualifies only the colliding names with their namespace path", () => {
		const kennel = { name: "Kennel" } as unknown as Namespace;
		const store = { name: "Store" } as unknown as Namespace;
		const toys = { name: "Toys", namespace: store } as unknown as Namespace;

		const kennelPet = {
			kind: "Model",
			name: "Pet",
			namespace: kennel,
		} as unknown as Model;
		const toyPet = {
			kind: "Model",
			name: "Pet",
			namespace: toys,
		} as unknown as Model;
		const shelf = {
			kind: "Model",
			name: "Shelf",
			namespace: kennel,
		} as unknown as Model;
		const size = {
			kind: "Enum",
			name: "Size",
			namespace: toys,
		} as unknown as Enum;

		const { names, conflicts } = __test.assignSchemaNames([
			kennelPet,
			toyPet,
			shelf,
			size,
		]);

		assert.equal(names.get(kennelPet), "KennelPet");
		assert.equal(names.get(toyPet), "StoreToysPet");
		assert.equal(names.get(shelf), "Shelf");
		assert.equal(names.get(size), "Size");
		assert.equal(conflicts.length, 0);
	});

	it("reports a conflict a namespace path cannot tell apart", () => {
		const kennel = { name: "Kennel" } as unknown as Namespace;
		const kennelPet = {
			kind: "Model",
			name: "Pet",
			namespace: kennel,
		} as unknown as Model;
		const rootPet = { kind: "Model", name: "Pet" } as unknown as Model;
		const collidingRootModel = {
			kind: "Model",
			name: "KennelPet",
		} as unknown as Model;

		const { names, conflicts } = __test.assignSchemaNames([
			kennelPet,
			rootPet,
			collidingRootModel,
		]);

		assert.equal(names.get(kennelPet), "KennelPet");
		assert.equal(names.get(rootPet), "Pet");
		assert.deepEqual(conflicts, [collidingRootModel]);
	});

	// === containsTemplateParameter ===

	it("returns false for non-template type", () => {
		const scalarType = { kind: "Scalar", name: "string" } as unknown as Type;
		assert.equal(__test.containsTemplateParameter(scalarType), false);
	});

	it("returns true for TemplateParameter nested inside Array model", () => {
		const arrayWithTemplate = {
			kind: "Model",
			name: "Array",
			indexer: { value: { kind: "TemplateParameter" } },
		} as unknown as Type;
		assert.equal(__test.containsTemplateParameter(arrayWithTemplate), true);
	});

	// === isTemplateDeclaration ===

	it("returns false for model without template params", () => {
		const model = {
			kind: "Model",
			name: "Simple",
			properties: new Map(),
		} as unknown as Model;
		assert.equal(__test.isTemplateDeclaration(model), false);
	});

	it("returns true for model with node.templateParameters", () => {
		const model = {
			kind: "Model",
			name: "Container",
			node: { templateParameters: [{ kind: "TemplateParameter" }] },
			properties: new Map(),
		} as unknown as Model;
		assert.equal(__test.isTemplateDeclaration(model), true);
	});

	// === generateUnionSchema: model and literal variants ===

	it("generates union schema with Model type variants", () => {
		const union = {
			variants: new Map([
				["cat", { type: { kind: "Model", name: "Cat" } as unknown as Type }],
				["dog", { type: { kind: "Model", name: "Dog" } as unknown as Type }],
			]),
		} as unknown as Union;

		assert.equal(
			__test.generateUnionSchema(union),
			"z.union([CatSchema, DogSchema])",
		);
	});

	// === constraints ===

	it("appends string constraints in a stable order", () => {
		assert.equal(
			__test.applyConstraints("z.string()", {
				minLength: 2,
				maxLength: 8,
				pattern: "^[a-z]+$",
				format: "email",
			}),
			"z.string().email().regex(/^[a-z]+$/).min(2).max(8)",
		);
	});

	it("appends numeric constraints", () => {
		assert.equal(
			__test.applyConstraints("z.number()", { minValue: 1, maxValue: 5 }),
			"z.number().min(1).max(5)",
		);
	});

	it("appends maxItems to array schemas", () => {
		assert.equal(
			__test.applyConstraints("z.array(z.string())", { maxItems: 5 }),
			"z.array(z.string()).max(5)",
		);
	});

	it("appends minItems before maxItems to array schemas", () => {
		assert.equal(
			__test.applyConstraints("z.array(z.string())", {
				minItems: 1,
				maxItems: 5,
			}),
			"z.array(z.string()).min(1).max(5)",
		);
	});

	it("does not apply length constraints to a numeric schema", () => {
		assert.equal(
			__test.applyConstraints("z.number()", { minLength: 3, pattern: "x" }),
			"z.number()",
		);
	});

	it("does not apply value constraints to a string schema", () => {
		assert.equal(
			__test.applyConstraints("z.string()", { minValue: 3 }),
			"z.string()",
		);
	});

	it("maps known formats and ignores unknown ones", () => {
		assert.equal(
			__test.applyConstraints("z.string()", { format: "uuid" }),
			"z.string().uuid()",
		);
		assert.equal(
			__test.applyConstraints("z.string()", { format: "uri" }),
			"z.string().url()",
		);
		assert.equal(
			__test.applyConstraints("z.string()", { format: "ipv4" }),
			"z.string()",
		);
	});

	it("skips a format check the base schema already carries", () => {
		assert.equal(
			__test.applyConstraints("z.string().url()", { format: "url" }),
			"z.string().url()",
		);
	});

	it("leaves schemas that take no constraints untouched", () => {
		assert.equal(
			__test.applyConstraints("z.instanceof(Uint8Array)", { maxLength: 4 }),
			"z.instanceof(Uint8Array)",
		);
	});

	it("lets a refinement override the constraints it inherits", () => {
		assert.deepEqual(
			__test.mergeConstraints(
				{ minLength: 25, maxLength: 25, format: "uuid" },
				{ maxLength: 10 },
			),
			{
				minLength: 25,
				maxLength: 10,
				pattern: undefined,
				format: "uuid",
				minValue: undefined,
				maxValue: undefined,
			},
		);
	});

	it("renders patterns as regex literals, escaping unescaped slashes", () => {
		assert.equal(
			__test.toRegexLiteral("^[A-Z]{2}-\\d{4}$"),
			"/^[A-Z]{2}-\\d{4}$/",
		);
		assert.equal(__test.toRegexLiteral("a/b"), "/a\\/b/");
		assert.equal(__test.toRegexLiteral("a\\/b"), "/a\\/b/");
		assert.equal(__test.toRegexLiteral("a\nb"), 'new RegExp("a\\nb")');
	});

	it("generates union schema with Number and Boolean literal variants", () => {
		const union = {
			variants: new Map([
				["num", { type: { kind: "Number", value: 7 } as unknown as Type }],
				[
					"bool",
					{ type: { kind: "Boolean", value: false } as unknown as Type },
				],
			]),
		} as unknown as Union;

		assert.equal(
			__test.generateUnionSchema(union),
			"z.union([z.literal(7), z.literal(false)])",
		);
	});

	it("generates union schema with a null variant", () => {
		const union = {
			variants: new Map([
				["cat", { type: { kind: "Model", name: "Cat" } as unknown as Type }],
				[
					"none",
					{ type: { kind: "Intrinsic", name: "null" } as unknown as Type },
				],
			]),
		} as unknown as Union;

		// z.unknown() here would widen the union to accept every value.
		assert.equal(
			__test.generateUnionSchema(union),
			"z.union([CatSchema, z.null()])",
		);
	});

	it("maps intrinsic types to their zod equivalents", () => {
		const intrinsic = (name: string) =>
			__test.generateTypeSchema({ kind: "Intrinsic", name } as unknown as Type);

		assert.equal(intrinsic("null"), "z.null()");
		assert.equal(intrinsic("never"), "z.never()");
		assert.equal(intrinsic("void"), "z.void()");
		assert.equal(intrinsic("unknown"), "z.unknown()");
	});
});
