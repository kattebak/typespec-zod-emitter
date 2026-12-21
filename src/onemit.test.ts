import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { EmitContext } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { __test, $onEmit } from "./emitter.js";
import type { ZodEmitterOptions } from "./lib.js";

const packageRoot = join(import.meta.dirname, "..");
const outputDir = "/emit";

const Tester = createTester(packageRoot, {
	libraries: ["@typespec/http", "@typespec/openapi"],
});

async function emit(
	code: string,
	options: ZodEmitterOptions = {},
): Promise<Map<string, string>> {
	const result = await Tester.compile(code);

	await $onEmit({
		program: result.program,
		emitterOutputDir: outputDir,
		options,
	} as unknown as EmitContext<ZodEmitterOptions>);

	return new Map(
		[...result.fs.fs]
			.filter(([path]) => path.startsWith(`${outputDir}/`))
			.map(([path, content]) => [path.slice(outputDir.length + 1), content]),
	);
}

const petStore = `
	import "@typespec/http";
	using Http;

	@service
	namespace PetStore;

	model Pet {
		name: string;
		homepage: url;
	}

	@route("/pets")
	@post
	op adopt(@body pet: Pet): Pet;
`;

const petStoreWithoutOperations = `
	import "@typespec/http";
	using Http;

	@service
	namespace PetStore;

	model Pet {
		name: string;
	}
`;

const petStoreWithoutHttp = `
	namespace PetStore;

	model Pet {
		name: string;
	}
`;

const packageOptions: ZodEmitterOptions = {
	"package-name": "@petstore/schemas",
	"package-version": "1.2.3",
};

describe("$onEmit", () => {
	it("inlines inherited properties of an undeclared model", async () => {
		const files = await emit(`
			model Base { id: string; }
			model Wrapper<T> extends Base { value: T; }
			model Envelope { wrapper: Wrapper<int32>; }
		`);
		assert.ok(
			files
				.get("schemas.ts")
				?.includes(
					"wrapper: z.object({ id: z.string(), value: z.number().int() })",
				),
		);
	});

	it("emits schemas, middleware and the package scaffolding", async () => {
		const files = await emit(petStore, packageOptions);

		assert.deepEqual(
			[...files.keys()].sort(),
			[
				".npmignore",
				"README.md",
				"middleware.ts",
				"package.json",
				"schemas.ts",
				"tsconfig.json",
			].sort(),
		);
	});

	it("emits nothing for a spec with no models or enums", async () => {
		const files = await emit("namespace PetStore;", packageOptions);

		assert.deepEqual([...files.keys()], []);
	});

	it("emits only the schema file without a package name and version", async () => {
		const files = await emit(petStore);

		assert.deepEqual([...files.keys()].sort(), ["middleware.ts", "schemas.ts"]);
	});

	it("emits maxItems constraints on array properties", async () => {
		const files = await emit(`
			model BoundedList {
				@maxItems(5)
				values: string[];
			}
		`);

		assert.match(
			files.get("schemas.ts") ?? "",
			/values: z\.array\(z\.string\(\)\)\.max\(5\)$/m,
		);
	});

	it("emits minItems constraints on array properties", async () => {
		const files = await emit(`
			model NonEmptyList {
				@minItems(1)
				values: string[];
			}
		`);

		assert.match(
			files.get("schemas.ts") ?? "",
			/values: z\.array\(z\.string\(\)\)\.min\(1\)$/m,
		);
	});

	it("emits minItems and maxItems together on array properties", async () => {
		const files = await emit(`
			model RangedList {
				@minItems(1)
				@maxItems(5)
				values: string[];
			}
		`);

		assert.match(
			files.get("schemas.ts") ?? "",
			/values: z\.array\(z\.string\(\)\)\.min\(1\)\.max\(5\)$/m,
		);
	});

	it("bounds an array in a request body whose element type varies by visibility", async () => {
		const files = await emit(`
			import "@typespec/http";
			using Http;

			@service
			namespace Kennels;

			model Pup {
				@visibility(Lifecycle.Read)
				pupId: string;

				name: string;
			}

			model Litter {
				@maxItems(2)
				pups: Pup[];

				@minItems(1)
				@maxItems(3)
				runts?: Pup[];
			}

			@route("/litters")
			@post
			op register(@body litter: Litter): Litter;
		`);

		const middleware = files.get("middleware.ts") ?? "";
		assert.match(
			middleware,
			/pups: z\.array\(z\.object\(\{ name: z\.string\(\) \}\)\)\.max\(2\),/,
		);
		assert.match(
			middleware,
			/runts: z\.array\(z\.object\(\{ name: z\.string\(\) \}\)\)\.min\(1\)\.max\(3\)\.optional\(\)/,
		);
	});

	it("bounds collections through unions, references and nesting", async () => {
		const files = await emit(`
			import "@typespec/openapi";
			using OpenAPI;

			@maxItems(9)
			model Tags is string[];

			@maxItems(3)
			model Row is int32[];

			@extension("maxProperties", 2)
			model Grid is Record<Row>;

			model Sheet {
				tags: Tags;
				@maxItems(4) fewTags?: Tags;
				@maxItems(5) scores?: int32[] | null;
				grid: Grid;
				@extension("maxProperties", 1) smallGrid: Grid;
			}
		`);
		const schemas = files.get("schemas.ts") ?? "";
		const count = (limit: number, noun: string) =>
			`.refine((value) => Object.keys(value).length <= ${limit}, { message: "must have at most ${limit} ${noun}" })`;

		for (const line of [
			"TagsSchema = z.array(z.string()).max(9);",
			"RowSchema = z.array(z.number().int()).max(3);",
			`GridSchema = z.record(z.string(), RowSchema)${count(2, "properties")};`,
			"tags: TagsSchema,",
			"fewTags: z.array(z.string()).max(4).optional(),",
			"scores: z.union([z.array(z.number().int()).max(5), z.null()]).optional(),",
			"grid: GridSchema,",
			`smallGrid: z.record(z.string(), RowSchema)${count(1, "property")}`,
		]) {
			assert.ok(schemas.includes(line), `${line}\n${schemas}`);
		}
	});

	it("keeps the items and limits of a collection it extends", async () => {
		const files = await emit(`
			import "@typespec/openapi";

			model Tag { name: string; }

			@TypeSpec.OpenAPI.extension("maxProperties", 1)
			model Labels extends Record<Tag> {}

			model Tags extends Array<Tag> {}

			model Holder { labels: Labels; tags: Tags; }
		`);
		const schemas = files.get("schemas.ts") ?? "";

		for (const line of [
			"LabelsSchema = z.record(z.string(), TagSchema).refine((value) => Object.keys(value).length <= 1,",
			"TagsSchema = z.array(TagSchema);",
			"labels: LabelsSchema,",
			"tags: TagsSchema",
		]) {
			assert.ok(schemas.includes(line), `${line}\n${schemas}`);
		}
		assert.ok(
			schemas.indexOf("const TagSchema") < schemas.indexOf("const TagsSchema"),
		);
	});

	it("keeps the tightest limit of a property and its type", async () => {
		const files = await emit(`
			@minItems(2)
			@maxItems(4)
			model Tags is string[];

			model Holder {
				@minItems(1) @maxItems(9) looser: Tags;
				@minItems(3) @maxItems(3) tighter: Tags;
			}
		`);
		const schemas = files.get("schemas.ts") ?? "";

		assert.match(
			schemas,
			/looser: z\.array\(z\.string\(\)\)\.min\(2\)\.max\(4\)/,
		);
		assert.match(
			schemas,
			/tighter: z\.array\(z\.string\(\)\)\.min\(3\)\.max\(3\)/,
		);
	});

	it("applies the limits declared on a body parameter", async () => {
		const files = await emit(`
			import "@typespec/http";
			using Http;

			@service
			namespace Kennels;

			model Tags is string[];

			@post
			op tag(@body @maxItems(1) tags: Tags): void;
		`);

		assert.match(
			files.get("middleware.ts") ?? "",
			/body: z\.array\(z\.string\(\)\)\.max\(1\),/,
		);
	});

	it("keeps a closed model strict in a request body rebuilt for visibility", async () => {
		const files = await emit(`
			import "@typespec/http";
			import "@typespec/openapi";
			using Http;
			using OpenAPI;

			@service
			namespace Kennels;

			@extension("additionalProperties", false)
			@extension("minProperties", 1)
			model Pup {
				@visibility(Lifecycle.Read) pupId?: string;
				name?: string;
			}

			@route("/pups")
			@post
			op register(@body pup: Pup): void;
		`);

		assert.ok(
			files
				.get("middleware.ts")
				?.includes(
					'z.strictObject({ name: z.string().optional() }).refine((value) => Object.keys(value).length >= 1, { message: "must have at least 1 property" })',
				),
		);
	});

	it("bounds the keys of every record with record-key-max-length", async () => {
		const files = await emit(
			"model Holder { nested: Record<Record<string>>; }",
			{
				"record-key-max-length": 64,
			},
		);

		assert.ok(
			files
				.get("schemas.ts")
				?.includes(
					"nested: z.record(z.string().max(64), z.record(z.string().max(64), z.string()))",
				),
		);
	});

	it("emits constants only for numeric enums and named scalar bounds", async () => {
		const spec = `
			import "@typespec/openapi";
			using OpenAPI;

			enum Limit { Small: 1, "extra-large": 10 }
			enum Color { Red, Green }

			@minValue(2)
			scalar Version extends int32;

			@maxValue(7)
			@extension("x-bound-names", #["Minimum", "Current"])
			scalar FormatVersion extends Version;

			model Document { version: FormatVersion; }
		`;
		const withConstants = await emit(spec, { "emit-constants": true });
		const constants = (withConstants.get("schemas.ts") ?? "").match(
			/^export const \w+ = \{.*$/gm,
		);

		assert.deepEqual(constants, [
			'export const Limit = { Small: 1, "extra-large": 10 } as const;',
			"export const FormatVersion = { Minimum: 2, Current: 7 } as const;",
		]);
		assert.equal(
			(await emit(spec)).get("schemas.ts")?.includes("as const"),
			false,
		);
	});

	it("skips the middleware when emit-middleware is false", async () => {
		const files = await emit(petStore, {
			...packageOptions,
			"emit-middleware": false,
		});

		assert.equal(files.has("middleware.ts"), false);

		const manifest = JSON.parse(files.get("package.json") ?? "{}");
		assert.deepEqual(Object.keys(manifest.exports), ["."]);

		const tsconfig = JSON.parse(files.get("tsconfig.json") ?? "{}");
		assert.deepEqual(tsconfig.include, ["schemas.ts"]);

		assert.equal(files.get("README.md")?.includes("Request Validation"), false);
	});

	it("skips the middleware for a spec that never imports the http library", async () => {
		const files = await emit(petStoreWithoutHttp, packageOptions);

		assert.equal(files.has("middleware.ts"), false);
		assert.equal(files.has("schemas.ts"), true);
	});

	it("skips the middleware for a service with no operations", async () => {
		const files = await emit(petStoreWithoutOperations, packageOptions);

		assert.equal(files.has("middleware.ts"), false);
		assert.equal(files.has("schemas.ts"), true);
	});

	it("honours custom output-file and middleware-file names", async () => {
		const files = await emit(petStore, {
			...packageOptions,
			"output-file": "validators.ts",
			"middleware-file": "guard.ts",
		});

		assert.equal(files.has("validators.ts"), true);
		assert.equal(files.has("schemas.ts"), false);
		assert.equal(files.has("guard.ts"), true);
		assert.equal(files.has("middleware.ts"), false);

		assert.match(files.get("guard.ts") ?? "", /from "\.\/validators\.js"/);

		const manifest = JSON.parse(files.get("package.json") ?? "{}");
		assert.equal(manifest.main, "./validators.js");
		assert.equal(manifest.types, "./validators.d.ts");
		assert.deepEqual(manifest.exports, {
			".": { types: "./validators.d.ts", default: "./validators.js" },
			"./guard": { types: "./guard.d.ts", default: "./guard.js" },
		});

		const tsconfig = JSON.parse(files.get("tsconfig.json") ?? "{}");
		assert.deepEqual(tsconfig.include, ["validators.ts", "guard.ts"]);

		assert.match(files.get("README.md") ?? "", /@petstore\/schemas\/guard/);
	});

	it("declares a zod 3 and zod 4 peer range on the generated package", async () => {
		const files = await emit(petStore, packageOptions);

		assert.match(files.get("schemas.ts") ?? "", /z\.string\(\)\.url\(\)/);

		const manifest = JSON.parse(files.get("package.json") ?? "{}");
		assert.equal(manifest.peerDependencies.zod, __test.ZOD_PEER_RANGE);
		assert.equal(__test.ZOD_PEER_RANGE, "^3.23.0 || ^4.0.0");

		const readme = files.get("README.md") ?? "";
		assert.ok(readme.includes(__test.ZOD_PEER_RANGE));
	});

	it("merges package-json over the generated manifest", async () => {
		const files = await emit(petStore, {
			...packageOptions,
			"package-json": {
				name: "ignored",
				version: "0.0.0",
				license: "MIT",
				files: ["schemas.js", "schemas.d.ts"],
				scripts: { test: "node --test" },
				peerDependencies: { zod: "^4.0.0" },
			},
		});

		const manifest = JSON.parse(files.get("package.json") ?? "{}");
		assert.equal(manifest.name, "@petstore/schemas");
		assert.equal(manifest.version, "1.2.3");
		assert.equal(manifest.type, "module");
		assert.equal(manifest.license, "MIT");
		assert.deepEqual(manifest.files, ["schemas.js", "schemas.d.ts"]);
		assert.deepEqual(manifest.scripts, {
			prepare: "tsc",
			test: "node --test",
		});
		assert.deepEqual(manifest.peerDependencies, { zod: "^4.0.0" });

		const readme = files.get("README.md") ?? "";
		assert.ok(readme.includes("The zod peer range is `^4.0.0`."));
		assert.equal(readme.includes("3.23"), false);
	});

	it("skips the README when emit-readme is false", async () => {
		const files = await emit(petStore, {
			...packageOptions,
			"emit-readme": false,
		});

		assert.equal(files.has("README.md"), false);
		assert.equal(files.has("package.json"), true);
	});

	it("declares the same zod range for the emitter itself", async () => {
		const manifest = JSON.parse(
			await readFile(join(packageRoot, "package.json"), "utf8"),
		);

		assert.equal(manifest.peerDependencies.zod, __test.ZOD_PEER_RANGE);
		assert.equal(manifest.devDependencies.zod3, "npm:zod@^3.23.0");
		assert.equal(manifest.devDependencies.zod4, "npm:zod@^4.0.0");
	});

	it("type-checks open-decode output for a spec with hundreds of models", async () => {
		const models = Array.from(
			{ length: 300 },
			(_, i) =>
				`enum E${i} { A${i}, B${i} } model M${i} { e: E${i}; u: "x${i}" | M${i ? i - 1 : 0}[]; }`,
		);
		const files = await emit(models.join("\n"), { "open-decode": true });
		await mkdir(join(packageRoot, "build"), { recursive: true });
		const dir = await mkdtemp(join(packageRoot, "build", "open-decode-"));
		await writeFile(join(dir, "schemas.ts"), files.get("schemas.ts") ?? "");
		const tsc = spawnSync(process.execPath, [
			join(packageRoot, "node_modules/typescript/bin/tsc"),
			...["--noEmit", "--strict", "--skipLibCheck", "--target", "ES2020"],
			...["--module", "ESNext", "--moduleResolution", "bundler"],
			join(dir, "schemas.ts"),
		]);
		await rm(dir, { recursive: true });
		assert.equal(tsc.status, 0, tsc.stdout.toString());
	});

	it("keeps optional enum and union references closed in open-decode output", async () => {
		const files = await emit(
			`enum Color { Red, Green }
			model A { kind: "a"; } model B { kind: "b"; }
			@discriminated(#{ envelope: "none", discriminatorPropertyName: "kind" })
			union Shape { a: A, b: B }
			model Holder { color?: Color; shape?: Shape; }`,
			{ "open-decode": true },
		);
		await mkdir(join(packageRoot, "build"), { recursive: true });
		const dir = await mkdtemp(join(packageRoot, "build", "open-optional-"));
		await mkdir(join(dir, "node_modules"));
		await symlink(
			join(packageRoot, "node_modules/zod4"),
			join(dir, "node_modules/zod"),
		);
		await writeFile(join(dir, "schemas.ts"), files.get("schemas.ts") ?? "");
		await writeFile(
			join(dir, "check.ts"),
			`import type { z } from "zod";
			import { ColorSchema, HolderSchema, decode } from "./schemas.js";
			type Closed = Required<z.infer<typeof HolderSchema>>;
			// @ts-expect-error the closed color excludes "Unrecognised"
			export const color: Closed["color"] = "Unrecognised";
			// @ts-expect-error the closed shape excludes "Unrecognised"
			export const shape: Closed["shape"]["kind"] = "Unrecognised";
			export const options: readonly ("Red" | "Green")[] = ColorSchema.options;
			export const red: "Red" = ColorSchema.enum.Red;
			type Open = Required<Extract<ReturnType<typeof decode<"HolderSchema">>, { success: true }>["data"]>;
			export const openColor: Open["color"] = "Unrecognised";
			export const openShape: Open["shape"]["kind"] = "Unrecognised";`,
		);
		const tsc = spawnSync(process.execPath, [
			join(packageRoot, "node_modules/typescript/bin/tsc"),
			...["--noEmit", "--strict", "--skipLibCheck", "--target", "ES2020"],
			...["--module", "ESNext", "--moduleResolution", "bundler"],
			join(dir, "check.ts"),
		]);
		await rm(dir, { recursive: true });
		assert.equal(tsc.status, 0, tsc.stdout.toString());
	});
});

async function emitUnion(variants: string, union: string): Promise<string> {
	const [result] = await Tester.compileAndDiagnose(`
		import "@typespec/openapi";
		enum Kind { A: "A", B: "B" }
		${variants}
		${union}
		model Holder { shape: Shape; }
	`);

	await $onEmit({
		program: result.program,
		emitterOutputDir: outputDir,
		options: { "emit-middleware": false },
	} as unknown as EmitContext<ZodEmitterOptions>);

	const schemas = result.fs.fs.get(`${outputDir}/schemas.ts`) ?? "";
	return schemas.match(/shape: (.*)/)?.[1] ?? "";
}

const noEnvelope =
	'@discriminated(#{ envelope: "none", discriminatorPropertyName: "kind" })';

describe("discriminated unions", () => {
	it("emits z.discriminatedUnion for enum member discriminators", async () => {
		const shape = await emitUnion(
			"model Alpha { kind: Kind.A; a: string; } model Beta { kind: Kind.B; b: string; }",
			`${noEnvelope} union Shape { A: Alpha, B: Beta }`,
		);

		assert.equal(
			shape,
			'z.discriminatedUnion("kind", [AlphaSchema, BetaSchema])',
		);
	});

	it("emits z.discriminatedUnion for string literal discriminators", async () => {
		const shape = await emitUnion(
			'model Alpha { kind: "A"; } model Beta { kind: "B"; }',
			`${noEnvelope} union Shape { A: Alpha, B: Beta }`,
		);

		assert.equal(
			shape,
			'z.discriminatedUnion("kind", [AlphaSchema, BetaSchema])',
		);
	});

	const fallbacks: [string, string, string][] = [
		[
			"a closed variant with a property count",
			'@TypeSpec.OpenAPI.extension("additionalProperties", false) @TypeSpec.OpenAPI.extension("minProperties", 2) model Alpha { kind: Kind.A; a?: string; } model Beta { kind: Kind.B; }',
			`${noEnvelope} union Shape { A: Alpha, B: Beta }`,
		],
		[
			"an undecorated union",
			"model Alpha { kind: Kind.A; } model Beta { kind: Kind.B; }",
			"union Shape { A: Alpha, B: Beta }",
		],
		[
			"the default object envelope",
			"model Alpha { kind: Kind.A; } model Beta { kind: Kind.B; }",
			'@discriminated(#{ discriminatorPropertyName: "kind" }) union Shape { A: Alpha, B: Beta }',
		],
		[
			"a non-literal discriminator",
			"model Alpha { kind: string; } model Beta { kind: Kind.B; }",
			`${noEnvelope} union Shape { A: Alpha, B: Beta }`,
		],
		[
			"an optional discriminator",
			"model Alpha { kind?: Kind.A; } model Beta { kind: Kind.B; }",
			`${noEnvelope} union Shape { A: Alpha, B: Beta }`,
		],
		[
			"a missing discriminator",
			"model Alpha { a: string; } model Beta { kind: Kind.B; }",
			`${noEnvelope} union Shape { A: Alpha, B: Beta }`,
		],
		[
			"a variant that is not a model",
			"model Beta { kind: Kind.B; }",
			`${noEnvelope} union Shape { A: string, B: Beta }`,
		],
		[
			"a default variant",
			"model Alpha { kind: Kind.A; } model Beta { kind: Kind.B; } model Other { kind: string; }",
			`${noEnvelope} union Shape { A: Alpha, B: Beta, Other }`,
		],
	];

	for (const [label, variants, union] of fallbacks) {
		it(`falls back to z.union for ${label}`, async () => {
			const shape = await emitUnion(variants, union);
			assert.match(shape, /^z\.union\(\[/);
		});
	}
});
