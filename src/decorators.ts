import type { Type } from "@typespec/compiler";

// These decorators belong to optional libraries, so their arguments are read
// off the type graph instead of importing the libraries' accessors.
function decoratorArguments(
	target: Type,
	library: "OpenAPI" | "JsonSchema",
	name: string,
): unknown[][] {
	if (!("decorators" in target)) return [];
	return target.decorators
		.filter(
			({ definition }) =>
				definition?.name === name &&
				definition.namespace.name === library &&
				definition.namespace.namespace?.name === "TypeSpec",
		)
		.map(({ args }) => args.map(({ jsValue }) => jsValue));
}

// A decorator copied through `model is` comes first, so the last one wins.
export function openApiExtension(target: Type, key: string): unknown {
	return decoratorArguments(target, "OpenAPI", "@extension")
		.reverse()
		.find(([name]) => name === key)?.[1];
}

export function propertyLimits(target: Type): {
	minProperties?: number;
	maxProperties?: number;
} {
	const limit = (key: "minProperties" | "maxProperties") => {
		const value =
			openApiExtension(target, key) ??
			decoratorArguments(target, "JsonSchema", `@${key}`).pop()?.[0];
		return typeof value === "number" ? value : undefined;
	};
	return {
		minProperties: limit("minProperties"),
		maxProperties: limit("maxProperties"),
	};
}
