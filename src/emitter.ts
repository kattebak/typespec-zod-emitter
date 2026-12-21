import type { EmitContext } from "@typespec/compiler";
import {
	type Enum,
	emitFile,
	getDiscriminatedUnion,
	getFormat,
	getMaxItems,
	getMaxLength,
	getMaxValue,
	getMinItems,
	getMinLength,
	getMinValue,
	getPattern,
	type Model,
	type ModelProperty,
	type Namespace,
	type Program,
	resolvePath,
	type Scalar,
	type Type,
	type Union,
} from "@typespec/compiler";
import { $ } from "@typespec/compiler/typekit";
import { openApiExtension, propertyLimits } from "./decorators.js";
import { reportDiagnostic, type ZodEmitterOptions } from "./lib.js";
import { generateMiddleware } from "./middleware.js";
import { decodeRuntime } from "./open-decode.js";

// Emitted schemas call z.string().date()/.time(), added in zod 3.23. The
// string format checks are deprecated in zod 4 but still present.
const ZOD_PEER_RANGE = "^3.23.0 || ^4.0.0";

type NamedUnion = Union & { name: string };
type DeclaredType = Model | Enum | NamedUnion | Scalar;
type SchemaNames = ReadonlyMap<Model | Enum | Union | Scalar, string>;

interface SchemaOptions {
	open?: boolean;
	recordKeyMaxLength?: number;
}

export async function $onEmit(context: EmitContext<ZodEmitterOptions>) {
	const models: Model[] = [];
	const enums: Enum[] = [];
	const unions: NamedUnion[] = [];
	const boundedScalars: Scalar[] = [];
	const {
		"open-decode": open = false,
		"emit-constants": emitConstants = false,
		"record-key-max-length": recordKeyMaxLength,
	} = context.options;
	const schemaOptions: SchemaOptions = { open, recordKeyMaxLength };
	const typekit = $(context.program);

	function collectTypes(namespace: Namespace) {
		if (open && !isTypeSpecIntrinsic(namespace)) {
			for (const union of namespace.unions.values()) {
				if (union.name && typekit.type.isUserDefined(union))
					unions.push(union as NamedUnion);
			}
		}
		if (emitConstants && !isTypeSpecIntrinsic(namespace)) {
			for (const scalar of namespace.scalars.values()) {
				if (openApiExtension(scalar, BOUND_NAMES) !== undefined)
					boundedScalars.push(scalar);
			}
		}
		for (const [_, model] of namespace.models) {
			if (
				!isIntrinsicModel(model) &&
				!isTypeSpecIntrinsic(namespace) &&
				typekit.type.isUserDefined(model) &&
				!isTemplateDeclaration(model)
			) {
				models.push(model);
			}
		}

		for (const [_, enumType] of namespace.enums) {
			if (
				!isTypeSpecIntrinsic(namespace) &&
				typekit.type.isUserDefined(enumType)
			) {
				enums.push(enumType);
			}
		}

		for (const [_, ns] of namespace.namespaces) {
			collectTypes(ns);
		}
	}

	const globalNamespace = context.program.getGlobalNamespaceType();
	collectTypes(globalNamespace);

	const declarations: DeclaredType[] = [
		...models,
		...enums,
		...unions,
		...boundedScalars,
	];
	if (!declarations.length) return;
	const { names: schemaNames, conflicts } = assignSchemaNames(declarations);

	for (const declaration of declarations) {
		const name = schemaNames.get(declaration);
		if (name && name !== declaration.name) {
			reportDiagnostic(context.program, {
				code: "schema-name-qualified",
				format: { name: declaration.name, qualified: name },
				target: declaration,
			});
		}
	}

	for (const declaration of conflicts) {
		reportDiagnostic(context.program, {
			code: "duplicate-schema-name",
			format: { name: schemaNames.get(declaration) ?? declaration.name },
			target: declaration,
		});
	}

	const outputDir = context.emitterOutputDir;
	const outputFile = context.options["output-file"] ?? "schemas.ts";
	const packageName = context.options["package-name"];
	const packageVersion = context.options["package-version"];

	const content = generateZodSchemas(
		models,
		enums,
		unions,
		schemaOptions,
		packageName,
		packageVersion,
		schemaNames,
		context.program,
		emitConstants
			? generateConstants(context.program, enums, boundedScalars, schemaNames)
			: "",
	);

	await emitFile(context.program, {
		path: resolvePath(outputDir, outputFile),
		content,
	});

	const middlewareFile = context.options["middleware-file"] ?? "middleware.ts";
	const middleware =
		context.options["emit-middleware"] === false
			? undefined
			: generateMiddleware(
					context.program,
					{
						type: (type, property) =>
							generateTypeSchema(
								type,
								schemaNames,
								context.program,
								undefined,
								{ recordKeyMaxLength },
								property,
							),
						property: (property) =>
							generatePropertySchema(
								property,
								schemaNames,
								context.program,
								undefined,
								{ recordKeyMaxLength },
							),
						array: (model, element, property) =>
							arraySchema(model, element, context.program, property),
						record: (model, value, property) =>
							recordSchema(
								model,
								value,
								context.program,
								{ recordKeyMaxLength },
								property,
							),
						object: objectSchema,
						propertyName: quotePropertyName,
						properties: getAllProperties,
						indexer: modelIndexer,
					},
					{
						schemaNames: new Set(
							declarations.map(
								(type) => `${schemaName(type, schemaNames)}Schema`,
							),
						),
						schemasModule: moduleSpecifier(outputFile),
						packageName,
						packageVersion,
					},
				);

	if (middleware) {
		await emitFile(context.program, {
			path: resolvePath(outputDir, middlewareFile),
			content: middleware,
		});
	}

	// Generate package.json if both package-name and package-version are provided
	if (packageName && packageVersion) {
		const packageJson = generatePackageJson(
			packageName,
			packageVersion,
			outputFile,
			middleware ? middlewareFile : undefined,
			context.options["package-json"],
		);
		await emitFile(context.program, {
			path: resolvePath(outputDir, "package.json"),
			content: `${JSON.stringify(packageJson, null, 2)}\n`,
		});

		if (context.options["emit-readme"] !== false) {
			const readmeContent = generateReadme(
				packageName,
				models,
				enums,
				schemaNames,
				middleware ? moduleName(middlewareFile) : undefined,
				zodPeerRange(packageJson),
			);
			await emitFile(context.program, {
				path: resolvePath(outputDir, "README.md"),
				content: readmeContent,
			});
		}

		// Generate tsconfig.json
		const tsconfigContent = generateTsConfig(
			middleware ? [outputFile, middlewareFile] : [outputFile],
		);
		await emitFile(context.program, {
			path: resolvePath(outputDir, "tsconfig.json"),
			content: tsconfigContent,
		});

		// Generate .npmignore
		const npmignoreContent = generateNpmIgnore();
		await emitFile(context.program, {
			path: resolvePath(outputDir, ".npmignore"),
			content: npmignoreContent,
		});
	}
}

function isIntrinsicModel(model: Model): boolean {
	const intrinsicNames = ["Array", "Record"];
	return intrinsicNames.includes(model.name);
}

function isTypeSpecIntrinsic(namespace: Namespace): boolean {
	const intrinsicNamespaces = ["TypeSpec", "Reflection"];
	return intrinsicNamespaces.includes(namespace.name);
}

function isTemplateDeclaration(model: Model): boolean {
	// Models with template parameters are template declarations (not instantiations)
	// e.g., model ResultList<T> { items: T[] }
	// We skip these because they can't be directly converted to Zod schemas

	// Check if the model declaration has template parameters in its syntax node
	if (model.node && "templateParameters" in model.node) {
		const templateParams = (
			model.node as { templateParameters?: readonly unknown[] }
		).templateParameters;
		if (templateParams && templateParams.length > 0) {
			return true;
		}
	}

	// Also check if any property has a type that is or contains a TemplateParameter
	for (const [_, prop] of model.properties) {
		if (containsTemplateParameter(prop.type)) {
			return true;
		}
	}

	return false;
}

function containsTemplateParameter(type: Type): boolean {
	if (type.kind === "TemplateParameter") {
		return true;
	}

	if (type.kind === "Model") {
		// Check array types like T[]
		if (type.name === "Array" && type.indexer) {
			return containsTemplateParameter(type.indexer.value);
		}
	}

	return false;
}

// An indexer is not copied to a model that extends an array or a record. One
// that adds properties to a record is emitted as an object of those.
function modelIndexer(model: Model): Model["indexer"] {
	if (model.indexer || !model.baseModel) return model.indexer;
	const inherited = modelIndexer(model.baseModel);
	if (inherited?.key.name === "string" && getAllProperties(model).size > 0) {
		return undefined;
	}
	return inherited;
}

function arrayElement(model: Model): Type | undefined {
	const indexer = modelIndexer(model);
	if (!indexer) return undefined;
	return model.name === "Array" || indexer.key.name === "integer"
		? indexer.value
		: undefined;
}

function recordValue(model: Model): Type | undefined {
	const indexer = modelIndexer(model);
	return indexer?.key.name === "string" ? indexer.value : undefined;
}

// A record that also declares properties is emitted as an object of those.
function isCollection(model: Model): boolean {
	if (arrayElement(model)) return true;
	return recordValue(model) !== undefined && getAllProperties(model).size === 0;
}

function namespaceSegments(type: DeclaredType): string[] {
	const segments: string[] = [];
	for (
		let namespace: Namespace | undefined = type.namespace;
		namespace?.name;
		namespace = namespace.namespace
	) {
		segments.unshift(namespace.name);
	}
	return segments;
}

// A declared name is unique per namespace, so prefixing the namespace path
// separates declarations that share a name. Only the names that actually
// collide are qualified, so a spec without collisions emits what it always did.
function assignSchemaNames(types: readonly DeclaredType[]): {
	names: Map<DeclaredType, string>;
	conflicts: DeclaredType[];
} {
	const byDeclaredName = new Map<string, DeclaredType[]>();
	for (const type of types) {
		const group = byDeclaredName.get(type.name);
		if (group) {
			group.push(type);
			continue;
		}
		byDeclaredName.set(type.name, [type]);
	}

	const names = new Map<DeclaredType, string>();
	const conflicts: DeclaredType[] = [];
	const taken = new Set<string>();

	for (const [declaredName, group] of byDeclaredName) {
		for (const type of group) {
			names.set(
				type,
				group.length === 1
					? declaredName
					: [...namespaceSegments(type), declaredName].join(""),
			);
		}
	}

	for (const type of types) {
		const name = names.get(type) ?? type.name;
		if (taken.has(name)) {
			conflicts.push(type);
			continue;
		}
		taken.add(name);
	}

	return { names, conflicts };
}

function schemaName(type: DeclaredType, names?: SchemaNames): string {
	return names?.get(type) ?? type.name;
}

function referencedTypes(model: Model): Set<DeclaredType> {
	const dependencies = new Set<DeclaredType>();

	function extractItemDependencies(collection: Model): void {
		const item = modelIndexer(collection)?.value;
		if (item) extractDependencies(item);
	}

	function extractDependencies(type: Type): void {
		switch (type.kind) {
			case "Model":
				if (dependencies.has(type)) break;
				if (isAnonymousModel(type)) {
					for (const prop of type.properties.values()) {
						extractDependencies(prop.type);
					}
				} else if (!isIntrinsicModel(type)) {
					dependencies.add(type);
				}
				extractItemDependencies(type);
				break;
			case "Enum":
				if (type.name) {
					dependencies.add(type);
				}
				break;
			case "Union":
				for (const variant of type.variants.values()) {
					extractDependencies(variant.type);
				}
				break;
		}
	}

	if (isCollection(model)) {
		extractItemDependencies(model);
	}

	// Inherited properties count: the emitted schema inlines them too.
	for (const [_, prop] of getAllProperties(model)) {
		extractDependencies(prop.type);
	}

	return dependencies;
}

function getModelDependencies(model: Model): Set<DeclaredType> {
	const dependencies = referencedTypes(model);
	dependencies.delete(model);
	return dependencies;
}

function isAnonymousModel(model: Model): boolean {
	return !model.name || model.name === "object";
}

interface SchemaOrder {
	sorted: Model[];
	cyclic: Set<Model>;
}

// Tarjan's algorithm: each strongly connected component is emitted after every
// component it depends on, so an acyclic graph keeps its depth-first order and
// only references inside a cycle point at a schema that is not yet defined.
// Dependencies are tracked by type identity, not by name: two models declared
// in different namespaces can share a name.
function orderSchemas(models: Model[]): SchemaOrder {
	const declared = new Set(models);
	const index = new Map<Model, number>();
	const lowLink = new Map<Model, number>();
	const stack: Model[] = [];
	const onStack = new Set<Model>();
	const sorted: Model[] = [];
	const cyclic = new Set<Model>();

	function dependenciesOf(model: Model): Model[] {
		return [...referencedTypes(model)].filter(
			(dependency): dependency is Model =>
				dependency.kind === "Model" && declared.has(dependency),
		);
	}

	function visit(model: Model): void {
		index.set(model, index.size);
		lowLink.set(model, index.get(model) ?? 0);
		stack.push(model);
		onStack.add(model);

		const dependencies = dependenciesOf(model);
		for (const dependency of dependencies) {
			if (!index.has(dependency)) {
				visit(dependency);
				lowLink.set(
					model,
					Math.min(lowLink.get(model) ?? 0, lowLink.get(dependency) ?? 0),
				);
			} else if (onStack.has(dependency)) {
				lowLink.set(
					model,
					Math.min(lowLink.get(model) ?? 0, index.get(dependency) ?? 0),
				);
			}
		}

		if (lowLink.get(model) !== index.get(model)) {
			return;
		}

		const component: Model[] = [];
		for (let member = stack.pop(); member; member = stack.pop()) {
			onStack.delete(member);
			component.unshift(member);
			if (member === model) {
				break;
			}
		}

		if (component.length > 1 || dependencies.includes(model)) {
			for (const member of component) {
				cyclic.add(member);
			}
		}
		sorted.push(...component);
	}

	for (const model of models) {
		if (!index.has(model)) {
			visit(model);
		}
	}

	return { sorted, cyclic };
}

function topologicalSort(models: Model[]): Model[] {
	return orderSchemas(models).sorted;
}

function generateZodSchemas(
	models: Model[],
	enums: Enum[],
	unions: NamedUnion[],
	options: SchemaOptions,
	packageName?: string,
	packageVersion?: string,
	schemaNames?: SchemaNames,
	program?: Program,
	constants = "",
): string {
	const { open = false } = options;
	const imports = 'import { z } from "zod";\n\n';

	let header = "";
	if (packageName || packageVersion) {
		header = "/**\n";
		if (packageName) {
			header += ` * Package: ${packageName}\n`;
		}
		if (packageVersion) {
			header += ` * Version: ${packageVersion}\n`;
		}
		header += " */\n\n";
	}

	const { sorted, cyclic } = orderSchemas(models);
	const enumSchemas = enums
		.map((enumType) => generateEnumSchema(enumType, schemaNames, open))
		.join("\n\n");

	const pending = new Set(sorted);
	const modelSchemas = sorted
		.map((model) => {
			const schema = generateModelSchema(
				model,
				schemaNames,
				program,
				pending,
				cyclic,
				options,
			);
			pending.delete(model);
			return schema;
		})
		.join("\n\n");

	const definitions = (enumSchemas ? `${enumSchemas}\n\n` : "") + modelSchemas;
	if (!open) return imports + header + constants + definitions;
	const unionSchemas = unions.map(
		(union) =>
			`const ${schemaName(union, schemaNames)}Schema = ${generateUnionSchema(union, schemaNames, program, undefined, options, cyclic)};`,
	);
	const declarations = [...enums, ...sorted, ...unions];
	const names = declarations.map(
		(type) => `${schemaName(type, schemaNames)}Schema`,
	);
	const aliases = [...cyclic].map((model) => {
		const name = schemaName(model, schemaNames);
		return `type ${name}Output<Open extends boolean> = ${generateDeclaredType(model, schemaNames, { cyclic, open, program })};\nexport type ${name} = ${name}Output<false>;`;
	});
	return `${imports}${header}${constants}${decodeRuntime}
function createSchemas<Open extends boolean>(open: Open) {
${[definitions, ...unionSchemas].filter(Boolean).join("\n\n")}
return { ${names.join(", ")} };
}
export const { ${names.join(", ")} } = createSchemas(false);
class OpenSchemas { // Separate methods let TypeScript serialize each schema independently.
${names.map((name) => `static ${name}() { return getOpen().${name}; }`).join("\n")}
}
${aliases.join("\n")}`;
}

function generateEnumSchema(
	enumType: Enum,
	schemaNames?: SchemaNames,
	open = false,
): string {
	return `${open ? "" : "export "}const ${schemaName(enumType, schemaNames)}Schema = ${enumExpression(enumType, open)};`;
}

const BOUND_NAMES = "x-bound-names";

function generateConstants(
	program: Program,
	enums: Enum[],
	scalars: Scalar[],
	schemaNames: SchemaNames,
): string {
	const constant = (
		type: Enum | Scalar,
		entries: readonly (readonly [string, number])[],
	) =>
		`export const ${schemaName(type, schemaNames)} = { ${entries.map(([name, value]) => `${quotePropertyName(name)}: ${value}`).join(", ")} } as const;\n\n`;

	const constants: string[] = [];
	for (const type of enums) {
		const entries = [...type.members.values()].flatMap(({ name, value }) =>
			typeof value === "number" ? [[name, value] as const] : [],
		);
		if (entries.length > 0 && entries.length === type.members.size)
			constants.push(constant(type, entries));
	}
	for (const scalar of scalars) {
		const names = openApiExtension(scalar, BOUND_NAMES);
		const { minValue, maxValue } = collectConstraints(program, scalar);
		if (
			!isNamePair(names) ||
			minValue === undefined ||
			maxValue === undefined
		) {
			reportDiagnostic(program, {
				code: "invalid-bound-names",
				format: { name: scalar.name },
				target: scalar,
			});
			continue;
		}
		constants.push(
			constant(scalar, [
				[names[0], minValue],
				[names[1], maxValue],
			]),
		);
	}
	return constants.join("");
}

function isNamePair(value: unknown): value is [string, string] {
	return (
		Array.isArray(value) &&
		value.length === 2 &&
		value.every((name) => typeof name === "string")
	);
}

function enumExpression(enumType: Enum, open: boolean): string {
	const values = enumValues(enumType);
	if (!values.length) return "z.never()";
	const kinds = new Set(values.map((value) => `z.${typeof value}()`));
	const schema = kinds.has("z.number()")
		? zodUnion(values.map(literalSchema))
		: `z.enum([${values.map((value) => JSON.stringify(value)).join(", ")}])`;
	if (!open) return schema;
	return `openSchema(open, ${schema}, () => ${zodUnion([...kinds])}.transform(unrecognisedValue))`;
}

function enumValues(type: Enum) {
	return Array.from(type.members.values(), (m) => m.value ?? m.name);
}

function zodUnion(schemas: string[]): string {
	return schemas.length === 1 ? schemas[0] : `z.union([${schemas.join(", ")}])`;
}

function isValidJavaScriptIdentifier(name: string): boolean {
	// Check if the name is a valid JavaScript identifier
	// Valid identifiers start with a letter, underscore, or dollar sign
	// and contain only letters, digits, underscores, or dollar signs
	const identifierRegex = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
	return identifierRegex.test(name) && !isReservedWord(name);
}

function isReservedWord(name: string): boolean {
	// JavaScript reserved words that need quoting
	const reserved = new Set([
		"break",
		"case",
		"catch",
		"class",
		"const",
		"continue",
		"debugger",
		"default",
		"delete",
		"do",
		"else",
		"export",
		"extends",
		"finally",
		"for",
		"function",
		"if",
		"import",
		"in",
		"instanceof",
		"new",
		"return",
		"super",
		"switch",
		"this",
		"throw",
		"try",
		"typeof",
		"var",
		"void",
		"while",
		"with",
		"yield",
		"let",
		"static",
		"enum",
		"await",
		"implements",
		"interface",
		"package",
		"private",
		"protected",
		"public",
	]);
	return reserved.has(name);
}

function quotePropertyName(name: string): string {
	return isValidJavaScriptIdentifier(name) ? name : JSON.stringify(name);
}

function getAllProperties(model: Model): Map<string, ModelProperty> {
	const props = new Map<string, ModelProperty>();
	if (model.baseModel) {
		for (const [name, prop] of getAllProperties(model.baseModel)) {
			props.set(name, prop);
		}
	}
	for (const [name, prop] of model.properties) {
		props.set(name, prop);
	}
	return props;
}

function generateModelSchema(
	model: Model,
	schemaNames?: SchemaNames,
	program?: Program,
	pending?: ReadonlySet<Model>,
	cyclic?: ReadonlySet<Model>,
	options: SchemaOptions = {},
): string {
	const { open = false } = options;
	const name = schemaName(model, schemaNames);
	const schema =
		generateCollectionSchema(model, schemaNames, program, pending, options) ??
		generateObjectSchema(model, schemaNames, program, pending, options);

	if (!cyclic?.has(model)) {
		return `${open ? "" : "export "}const ${name}Schema = ${schema};`;
	}
	if (open)
		return `const ${name}Schema = ${schema} as unknown as z.ZodType<${name}Output<Open>>;`;

	// A schema that refers to itself has no inferable type, so it is annotated
	// with a declared type instead.
	const declaredType = generateDeclaredType(model, schemaNames, { cyclic });
	return `export type ${name} = ${declaredType};\n\nexport const ${name}Schema: z.ZodType<${name}> = ${schema};`;
}

function generateObjectSchema(
	model: Model,
	schemaNames?: SchemaNames,
	program?: Program,
	pending?: ReadonlySet<Model>,
	options: SchemaOptions = {},
): string {
	const properties = [...getAllProperties(model)].map(
		([propName, prop]) =>
			`\t${quotePropertyName(propName)}: ${generatePropertySchema(prop, schemaNames, program, pending, options)}`,
	);
	return objectSchema(
		model,
		properties.length > 0 ? `{\n${properties.join(",\n")}\n}` : "{}",
	);
}

function objectSchema(model: Model, body: string): string {
	if (!isClosed(model)) return `z.object(${body})`;
	return `z.strictObject(${body})${propertyCountChecks(propertyLimits(model))}`;
}

function isClosed(model: Model): boolean {
	return openApiExtension(model, "additionalProperties") === false;
}

// zod 3 returns a wrapper from .refine() that z.discriminatedUnion rejects.
function isRefinedObject(type: Type): boolean {
	return (
		type.kind === "Model" &&
		isClosed(type) &&
		propertyCountChecks(propertyLimits(type)) !== ""
	);
}

function generateCollectionSchema(
	model: Model,
	schemaNames?: SchemaNames,
	program?: Program,
	pending?: ReadonlySet<Model>,
	options: SchemaOptions = {},
	property?: ModelProperty,
): string | undefined {
	const item = isCollection(model) && modelIndexer(model)?.value;
	if (!item) return undefined;
	const schema = generateTypeSchema(
		item,
		schemaNames,
		program,
		pending,
		options,
	);
	return arrayElement(model)
		? arraySchema(model, schema, program, property)
		: recordSchema(model, schema, program, options, property);
}

function arraySchema(
	model: Model,
	element: string,
	program?: Program,
	property?: ModelProperty,
): string {
	const schema = `z.array(${element})`;
	if (!program) return schema;
	return applyConstraints(schema, collectionLimits(program, model, property));
}

function recordSchema(
	model: Model,
	value: string,
	program?: Program,
	{ recordKeyMaxLength }: SchemaOptions = {},
	property?: ModelProperty,
): string {
	const key =
		recordKeyMaxLength === undefined
			? "z.string()"
			: `z.string().max(${recordKeyMaxLength})`;
	const schema = `z.record(${key}, ${value})`;
	if (!program) return schema;
	return (
		schema + propertyCountChecks(collectionLimits(program, model, property))
	);
}

type CollectionLimit =
	| "minItems"
	| "maxItems"
	| "minProperties"
	| "maxProperties";

function collectionLimits(
	program: Program,
	model: Model,
	property?: ModelProperty,
): Constraints {
	const sources: Constraints[] = property
		? [readConstraints(program, property)]
		: [];
	for (
		let current: Model | undefined = model;
		current;
		current = current.baseModel
	) {
		sources.push(readConstraints(program, current));
	}
	const tightest = (
		limit: CollectionLimit,
		pick: (...values: number[]) => number,
	) => {
		const limits = sources.flatMap((source) => source[limit] ?? []);
		return limits.length > 0 ? pick(...limits) : undefined;
	};
	return {
		minItems: tightest("minItems", Math.max),
		maxItems: tightest("maxItems", Math.min),
		minProperties: tightest("minProperties", Math.max),
		maxProperties: tightest("maxProperties", Math.min),
	};
}

function propertyCountChecks({
	minProperties,
	maxProperties,
}: Constraints): string {
	const check = (operator: string, limit: number, bound: string) =>
		`.refine((value) => Object.keys(value).length ${operator} ${limit}, { message: "must have at ${bound} ${limit} ${limit === 1 ? "property" : "properties"}" })`;
	return [
		minProperties ? check(">=", minProperties, "least") : "",
		maxProperties === undefined ? "" : check("<=", maxProperties, "most"),
	].join("");
}

type TypeOptions = {
	cyclic?: ReadonlySet<Model>;
	open?: boolean;
	program?: Program;
};

function generateDeclaredType(
	model: Model,
	schemaNames?: SchemaNames,
	options: TypeOptions = {},
): string {
	const item = isCollection(model) && modelIndexer(model)?.value;
	if (!item)
		return generateObjectType(getAllProperties(model), schemaNames, options);
	const type = generateTypeScriptType(item, schemaNames, options);
	// A type alias may refer to itself through an index signature, not Record.
	return arrayElement(model) ? `Array<${type}>` : `{ [key: string]: ${type} }`;
}

function generateObjectType(
	properties: ReadonlyMap<string, ModelProperty>,
	schemaNames?: SchemaNames,
	options: TypeOptions = {},
): string {
	const members = [...properties].map(([propName, prop]) => {
		const type = generateTypeScriptType(prop.type, schemaNames, options);
		// zod 3 infers a key holding unknown as optional.
		const optional = prop.optional || type === "unknown" ? "?" : "";
		return `${quotePropertyName(propName)}${optional}: ${type}`;
	});
	return members.length > 0 ? `{ ${members.join("; ")} }` : "{}";
}

function generateTypeScriptType(
	type: Type,
	schemaNames?: SchemaNames,
	options: TypeOptions = {},
): string {
	const { program, open } = options;
	switch (type.kind) {
		case "Scalar":
			return scalarTypeScriptType(type);
		case "Model":
			return modelTypeScriptType(type, schemaNames, options);
		case "Enum": {
			const values =
				!schemaNames || schemaNames.has(type)
					? [`z.infer<typeof ${schemaName(type, schemaNames)}Schema>`]
					: enumValues(type).map((value) => JSON.stringify(value));
			if (open && type.members.size)
				values.push('(Open extends true ? "Unrecognised" : never)');
			return values.join(" | ") || "never";
		}
		case "Union": {
			const variants = [...type.variants.values()].map(({ type }) =>
				generateTypeScriptType(type, schemaNames, options),
			);
			const key = open && program && discriminatorProperty(program, type);
			if (key) {
				const base = sharedBase(type);
				const shared = base && modelTypeScriptType(base, schemaNames, options);
				const fallback = `UnknownVariant<${JSON.stringify(key)}, ${shared ?? "{}"}>`;
				variants.push(`(Open extends true ? ${fallback} : never)`);
			}
			return variants.length > 0 ? variants.join(" | ") : "never";
		}
		case "String":
			return JSON.stringify(type.value);
		case "EnumMember":
			return JSON.stringify(type.value ?? type.name);
		case "Number":
		case "Boolean":
			return String(type.value);
		case "Intrinsic":
			return INTRINSIC_SCHEMA_MAP.has(type.name) ? type.name : "unknown";
		default:
			return "unknown";
	}
}

function modelTypeScriptType(
	model: Model,
	schemaNames?: SchemaNames,
	options: TypeOptions = {},
): string {
	const declaredName = schemaNames?.get(model);
	const recursive = declaredName && options.cyclic?.has(model);
	if (recursive && isCollection(model)) {
		return options.open ? `${declaredName}Output<Open>` : declaredName;
	}

	const element = arrayElement(model);
	if (element) {
		return `Array<${generateTypeScriptType(element, schemaNames, options)}>`;
	}

	const value = recordValue(model);
	if (value) {
		return `Record<string, ${generateTypeScriptType(value, schemaNames, options)}>`;
	}

	if (isAnonymousModel(model)) {
		return generateObjectType(model.properties, schemaNames, options);
	}

	if (!schemaNames) {
		return `z.infer<typeof ${model.name}Schema>`;
	}

	if (options.open && recursive) return `${declaredName}Output<Open>`;
	if (!declaredName || options.open) {
		return generateObjectType(getAllProperties(model), schemaNames, options);
	}

	return recursive ? declaredName : `z.infer<typeof ${declaredName}Schema>`;
}

const SCALAR_TYPE_MAP = new Map<string, string>([
	["z.string()", "string"],
	["z.number()", "number"],
	["z.boolean()", "boolean"],
	["z.instanceof(Uint8Array)", "Uint8Array"],
]);

function scalarTypeScriptType(scalar: Scalar): string {
	const schema = generateScalarSchema(scalar);
	for (const [prefix, type] of SCALAR_TYPE_MAP) {
		if (schema.startsWith(prefix)) {
			return type;
		}
	}
	return "unknown";
}

function generatePropertySchema(
	prop: ModelProperty,
	schemaNames?: SchemaNames,
	program?: Program,
	pending?: ReadonlySet<Model>,
	options: SchemaOptions = {},
): string {
	const { open = false } = options;
	let schema = generateTypeSchema(
		prop.type,
		schemaNames,
		program,
		pending,
		options,
		prop,
	);

	if (prop.optional) {
		// A method call on the unresolved conditional `openSchema` type leaks
		// the open output into the closed schema; `z.optional` resolves it.
		schema = open ? `z.optional(${schema})` : `${schema}.optional()`;
	}

	return schema;
}

function isConstrained(program?: Program, property?: ModelProperty): boolean {
	if (!program || !property) return false;
	return Object.values(readConstraints(program, property)).some(
		(limit) => limit !== undefined,
	);
}

// A property may narrow the constraints of its own type, so it is passed along
// as the last constraint source, through a union to each of its variants.
function generateTypeSchema(
	type: Type,
	schemaNames?: SchemaNames,
	program?: Program,
	pending?: ReadonlySet<Model>,
	options: SchemaOptions = {},
	property?: ModelProperty,
): string {
	const { open = false } = options;
	switch (type.kind) {
		case "Scalar":
			return generateScalarSchema(type, program, property);
		case "Model":
			return generateModelTypeSchema(
				type,
				schemaNames,
				program,
				pending,
				options,
				property,
			);
		case "Enum":
			if (schemaNames && !schemaNames.has(type))
				return enumExpression(type, open);
			return `${schemaName(type, schemaNames)}Schema`;
		case "Union": {
			const name = schemaNames?.get(type);
			if (name && !isConstrained(program, property))
				return `z.lazy(() => ${name}Schema)`;
			return generateUnionSchema(
				type,
				schemaNames,
				program,
				pending,
				options,
				undefined,
				property,
			);
		}
		case "String":
			return literalSchema(type.value);
		case "EnumMember":
			return literalSchema(type.value ?? type.name);
		case "Number":
			return `z.literal(${type.value})`;
		case "Boolean":
			return `z.literal(${type.value})`;
		case "Intrinsic":
			return INTRINSIC_SCHEMA_MAP.get(type.name) ?? "z.unknown()";
		default:
			return "z.unknown()";
	}
}

function literalSchema(value: string | number): string {
	return `z.literal(${JSON.stringify(value)})`;
}

// Without these, a `null` variant falls through to z.unknown() and the union
// it sits in accepts every value.
const INTRINSIC_SCHEMA_MAP = new Map<string, string>([
	["null", "z.null()"],
	["never", "z.never()"],
	["void", "z.void()"],
]);

const SCALAR_SCHEMA_MAP = new Map<string, string>([
	["string", "z.string()"],
	["int32", "z.number().int()"],
	["int64", "z.number()"],
	["float", "z.number()"],
	["float32", "z.number()"],
	["float64", "z.number()"],
	["decimal", "z.number()"],
	["numeric", "z.number()"],
	["integer", "z.number()"],
	["safeint", "z.number().int()"],
	["uint8", "z.number().int()"],
	["uint16", "z.number().int()"],
	["uint32", "z.number().int()"],
	["uint64", "z.number()"],
	["int8", "z.number().int()"],
	["int16", "z.number().int()"],
	["boolean", "z.boolean()"],
	["plainDate", "z.string().date()"],
	["plainTime", "z.string().time()"],
	["utcDateTime", "z.string().datetime()"],
	["offsetDateTime", "z.string().datetime({ offset: true })"],
	["duration", "z.string()"],
	["url", "z.string().url()"],
	["bytes", "z.instanceof(Uint8Array)"],
]);

// These types hold values past the safe range that .int() enforces in zod 4.
const WIDE_INTEGERS = new Set(["integer", "int64", "uint64"]);
const WHOLE_NUMBER_CHECK =
	'.refine(Number.isInteger, { message: "must be a whole number" })';

const FORMAT_CHECK_MAP = new Map<string, string>([
	["uuid", ".uuid()"],
	["url", ".url()"],
	["uri", ".url()"],
	["email", ".email()"],
]);

interface Constraints {
	minLength?: number;
	maxLength?: number;
	minItems?: number;
	maxItems?: number;
	pattern?: string;
	format?: string;
	minValue?: number;
	maxValue?: number;
	minProperties?: number;
	maxProperties?: number;
}

function readConstraints(program: Program, target: Type): Constraints {
	return {
		minLength: getMinLength(program, target),
		maxLength: getMaxLength(program, target),
		minItems: getMinItems(program, target),
		maxItems: getMaxItems(program, target),
		pattern: getPattern(program, target),
		format: getFormat(program, target),
		minValue: getMinValue(program, target),
		maxValue: getMaxValue(program, target),
		...propertyLimits(target),
	};
}

function mergeConstraints(base: Constraints, refinement: Constraints) {
	return {
		minLength: refinement.minLength ?? base.minLength,
		maxLength: refinement.maxLength ?? base.maxLength,
		pattern: refinement.pattern ?? base.pattern,
		format: refinement.format ?? base.format,
		minValue: refinement.minValue ?? base.minValue,
		maxValue: refinement.maxValue ?? base.maxValue,
	};
}

function collectConstraints(
	program: Program,
	scalar: Scalar,
	property?: ModelProperty,
): Constraints {
	// Root scalar first, so each refinement overrides the one it extends and
	// the property (if any) has the final say.
	const sources: Type[] = [];
	for (
		let current: Scalar | undefined = scalar;
		current;
		current = current.baseScalar
	) {
		sources.unshift(current);
	}
	if (property) {
		sources.push(property);
	}

	return sources.reduce<Constraints>(
		(merged, source) =>
			mergeConstraints(merged, readConstraints(program, source)),
		{},
	);
}

function toRegexLiteral(pattern: string): string {
	if (/[\n\r\u2028\u2029]/.test(pattern)) {
		return `new RegExp(${JSON.stringify(pattern)})`;
	}

	const escaped = pattern.replace(/\\.|\//g, (match) =>
		match === "/" ? "\\/" : match,
	);
	return `/${escaped}/`;
}

function applyConstraints(schema: string, constraints: Constraints): string {
	const checks: string[] = [];

	if (schema.startsWith("z.string()")) {
		const formatCheck = constraints.format
			? FORMAT_CHECK_MAP.get(constraints.format.toLowerCase())
			: undefined;
		if (formatCheck && !schema.includes(formatCheck)) {
			checks.push(formatCheck);
		}
		if (constraints.pattern !== undefined) {
			checks.push(`.regex(${toRegexLiteral(constraints.pattern)})`);
		}
		if (constraints.minLength !== undefined) {
			checks.push(`.min(${constraints.minLength})`);
		}
		if (constraints.maxLength !== undefined) {
			checks.push(`.max(${constraints.maxLength})`);
		}
	}

	if (schema.startsWith("z.number()")) {
		if (constraints.minValue !== undefined) {
			checks.push(`.min(${constraints.minValue})`);
		}
		if (constraints.maxValue !== undefined) {
			checks.push(`.max(${constraints.maxValue})`);
		}
	}

	if (schema.startsWith("z.array(")) {
		if (constraints.minItems !== undefined) {
			checks.push(`.min(${constraints.minItems})`);
		}
		if (constraints.maxItems !== undefined) {
			checks.push(`.max(${constraints.maxItems})`);
		}
	}

	return schema + checks.join("");
}

function generateScalarSchema(
	scalar: Scalar,
	program?: Program,
	property?: ModelProperty,
): string {
	// Walk from the current scalar UP to the root, returning the first
	// known mapping. This matches refined scalars (e.g. `url`, which extends
	// `string`) before they get walked past to their primitive root.
	let current: Scalar | undefined = scalar;
	while (current) {
		const mapped = SCALAR_SCHEMA_MAP.get(current.name);
		if (mapped) {
			const schema = program
				? applyConstraints(
						mapped,
						collectConstraints(program, scalar, property),
					)
				: mapped;
			// zod 3 returns a wrapper without .min() and .max() from .refine().
			return WIDE_INTEGERS.has(current.name)
				? schema + WHOLE_NUMBER_CHECK
				: schema;
		}
		current = current.baseScalar;
	}

	return "z.unknown()";
}

function generateModelTypeSchema(
	model: Model,
	schemaNames?: SchemaNames,
	program?: Program,
	pending?: ReadonlySet<Model>,
	options: SchemaOptions = {},
	property?: ModelProperty,
): string {
	const declaredName = schemaNames?.get(model);
	const reference = pending?.has(model)
		? `z.lazy(() => ${declaredName}Schema)`
		: `${declaredName}Schema`;

	if (isCollection(model)) {
		if (declaredName && !isConstrained(program, property)) return reference;
		const collection = generateCollectionSchema(
			model,
			schemaNames,
			program,
			pending,
			options,
			property,
		);
		if (collection) return collection;
	}

	const value = recordValue(model);
	if (value) {
		return recordSchema(
			model,
			generateTypeSchema(value, schemaNames, program, pending, options),
			program,
			options,
			property,
		);
	}

	if (schemaNames || isAnonymousModel(model)) {
		if (declaredName) return reference;

		const properties: string[] = [];
		for (const [propName, prop] of getAllProperties(model)) {
			const zodType = generatePropertySchema(
				prop,
				schemaNames,
				program,
				pending,
				options,
			);
			const quotedName = quotePropertyName(propName);
			properties.push(`${quotedName}: ${zodType}`);
		}
		const schemaBody =
			properties.length > 0 ? `{ ${properties.join(", ")} }` : "{}";
		return objectSchema(model, schemaBody);
	}

	return `${model.name}Schema`;
}

function generateUnionSchema(
	union: Union,
	schemaNames?: SchemaNames,
	program?: Program,
	pending?: ReadonlySet<Model>,
	options: SchemaOptions = {},
	cyclic?: ReadonlySet<Type>,
	property?: ModelProperty,
): string {
	const { open = false } = options;
	const variants = Array.from(union.variants.values());

	if (variants.length === 0) {
		return "z.never()";
	}

	const schemas = variants.map((variant) =>
		generateTypeSchema(
			variant.type,
			schemaNames,
			program,
			pending,
			options,
			property,
		),
	);

	const discriminator = program && discriminatorProperty(program, union);
	const key = JSON.stringify(discriminator);
	let closed = zodUnion(schemas);
	if (
		discriminator &&
		schemas.length > 1 &&
		!schemas.some((schema) => schema.startsWith("z.lazy(")) &&
		!variants.some(({ type }) => cyclic?.has(type) || isRefinedObject(type))
	) {
		closed = `z.discriminatedUnion(${key}, [${schemas.join(", ")}])`;
	}
	if (!open || !discriminator) return closed;
	const tags = JSON.stringify([...union.variants.keys()]);
	const base = sharedBase(union);
	const shared = base
		? `, () => ${generateTypeSchema(base, schemaNames, program, undefined, options)}`
		: "";
	return `openSchema(open, ${closed}, () => openVariant(${key}, ${tags}${shared}))`;
}

function sharedBase(union: Union): Model | undefined {
	function bases(model: Model): Model[] {
		const parents = model.sourceModels.map(({ model }) => model);
		if (model.baseModel) parents.unshift(model.baseModel);
		return parents.flatMap((base) => [base, ...bases(base)]);
	}
	const variants = [...union.variants.values()];
	const [first, ...rest] = variants.map((variant) =>
		bases(variant.type as Model),
	);
	return first?.find((base) => rest.every((parents) => parents.includes(base)));
}

// z.discriminatedUnion only takes object schemas that pin the discriminator to
// a unique literal; anything else stays a plain z.union.
function discriminatorProperty(
	program: Program,
	union: Union,
): string | undefined {
	const [discriminated] = getDiscriminatedUnion(program, union);
	if (
		!discriminated ||
		discriminated.options.envelope !== "none" ||
		discriminated.defaultVariant
	) {
		return undefined;
	}

	const propertyName = discriminated.options.discriminatorPropertyName;
	const seen = new Set<string>();
	for (const variant of union.variants.values()) {
		if (variant.type.kind !== "Model") {
			return undefined;
		}
		const property = variant.type.properties.get(propertyName);
		if (!property || property.optional) {
			return undefined;
		}
		const value = literalValue(property.type);
		if (value === undefined) {
			return undefined;
		}
		const key = JSON.stringify(value);
		if (seen.has(key)) {
			return undefined;
		}
		seen.add(key);
	}

	return propertyName;
}

function literalValue(type: Type): string | number | boolean | undefined {
	switch (type.kind) {
		case "String":
		case "Number":
		case "Boolean":
			return type.value;
		case "EnumMember":
			return type.value ?? type.name;
		default:
			return undefined;
	}
}

function moduleName(fileName: string): string {
	return fileName.replace(/\.tsx?$/, "");
}

function moduleSpecifier(fileName: string): string {
	return `./${moduleName(fileName)}.js`;
}

function generatePackageJson(
	packageName: string,
	packageVersion: string,
	outputFile: string,
	middlewareFile?: string,
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	const middlewareExport = middlewareFile
		? {
				[`./${moduleName(middlewareFile)}`]: {
					types: `./${moduleName(middlewareFile)}.d.ts`,
					default: moduleSpecifier(middlewareFile),
				},
			}
		: {};

	const schemasTypes = `./${moduleName(outputFile)}.d.ts`;
	const schemasDefault = moduleSpecifier(outputFile);

	const generated: Record<string, unknown> = {
		name: packageName,
		version: packageVersion,
		type: "module",
		main: schemasDefault,
		types: schemasTypes,
		exports: {
			".": {
				types: schemasTypes,
				default: schemasDefault,
			},
			...middlewareExport,
		},
		scripts: {
			prepare: "tsc",
		},
		peerDependencies: {
			zod: ZOD_PEER_RANGE,
		},
		devDependencies: {
			typescript: "^5.0.0",
		},
	};

	const merged = { ...generated };
	for (const [field, value] of Object.entries(overrides)) {
		const base = generated[field];
		merged[field] =
			isPlainObject(base) && isPlainObject(value)
				? { ...base, ...value }
				: value;
	}

	return { ...merged, name: packageName, version: packageVersion };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function zodPeerRange(packageJson: Record<string, unknown>): unknown {
	const peers = packageJson.peerDependencies;
	return isPlainObject(peers) ? peers.zod : undefined;
}

function generateReadme(
	packageName: string,
	models: Model[],
	enums: Enum[],
	schemaNames?: SchemaNames,
	middlewareModule?: string,
	zodRange: unknown = ZOD_PEER_RANGE,
): string {
	const schemaList = [
		...enums.map(
			(e) => `- \`${schemaName(e, schemaNames)}Schema\` - Enum for ${e.name}`,
		),
		...models.map(
			(m) => `- \`${schemaName(m, schemaNames)}Schema\` - ${m.name} model`,
		),
	];

	const middlewareSection = middlewareModule
		? `
## Request Validation

\`${packageName}/${middlewareModule}\` carries the operation map and a request-validation
middleware for an openapi-generator \`typescript-fetch\` client. Attach it to the
client configuration and every JSON request body is validated against its
operation schema before the request is sent.

\`\`\`typescript
import { Configuration, DefaultApi } from "./generated-client";
import { validationMiddleware } from "${packageName}/${middlewareModule}";

const api = new DefaultApi(
  new Configuration({ basePath, middleware: [validationMiddleware] }),
);
\`\`\`

An invalid body rejects with a \`RequestValidationError\` carrying the zod
\`issues\`. Use \`createValidationMiddleware({ validate: false })\` to attach the
middleware with validation turned off.
`
		: "";

	const exampleName = models[0]
		? schemaName(models[0], schemaNames)
		: undefined;

	const zodSupport =
		zodRange === ZOD_PEER_RANGE
			? `The schemas run on zod 3.23 and later and on zod 4; the peer range is
\`${ZOD_PEER_RANGE}\`.`
			: `The zod peer range is \`${zodRange}\`.`;

	return `# ${packageName}

Auto-generated Zod schemas from TypeSpec definitions.

## Installation

\`\`\`bash
npm install ${packageName} zod
\`\`\`

${zodSupport}

## Usage

\`\`\`typescript
import { ${exampleName}Schema } from "${packageName}";
import { z } from "zod";

// Validate data
const data = {
  // your data here
};

const validated = ${exampleName}Schema.parse(data);

// Type inference
type ${exampleName} = z.infer<typeof ${exampleName}Schema>;
\`\`\`

## Available Schemas

${schemaList.join("\n")}
${middlewareSection}
## Generated by

This package was generated using [@kattebak/typespec-zod-emitter](https://github.com/kattebak/typespec-zod-emitter).
`;
}

function generateTsConfig(files: string[] = ["schemas.ts"]): string {
	const tsconfig = {
		compilerOptions: {
			target: "ES2020",
			module: "ESNext",
			moduleResolution: "bundler",
			declaration: true,
			declarationMap: true,
			sourceMap: true,
			outDir: ".",
			rootDir: ".",
			strict: true,
			esModuleInterop: true,
			skipLibCheck: true,
			forceConsistentCasingInFileNames: true,
		},
		include: files,
		exclude: ["node_modules"],
	};

	return `${JSON.stringify(tsconfig, null, 2)}\n`;
}

function generateNpmIgnore(): string {
	return `tsconfig.json
*.tsp
tsp-output/
node_modules/
*.log
.DS_Store
`;
}

export const __test = {
	ZOD_PEER_RANGE,
	applyConstraints,
	assignSchemaNames,
	containsTemplateParameter,
	generateEnumSchema,
	generateModelSchema,
	generateModelTypeSchema,
	generatePropertySchema,
	generateScalarSchema,
	generateTypeSchema,
	generateUnionSchema,
	generateTypeScriptType,
	generateZodSchemas,
	getAllProperties,
	getModelDependencies,
	isTemplateDeclaration,
	isValidJavaScriptIdentifier,
	mergeConstraints,
	orderSchemas,
	quotePropertyName,
	toRegexLiteral,
	topologicalSort,
};
