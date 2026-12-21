import {
	createTypeSpecLibrary,
	type JSONSchemaType,
	paramMessage,
} from "@typespec/compiler";

export interface ZodEmitterOptions {
	"output-dir"?: string;
	"output-file"?: string;
	"package-name"?: string;
	"package-version"?: string;
	"package-json"?: Record<string, unknown>;
	"emit-readme"?: boolean;
	"emit-middleware"?: boolean;
	"middleware-file"?: string;
	"open-decode"?: boolean;
	"emit-constants"?: boolean;
	"record-key-max-length"?: number;
}

const emitterOptionsSchema: JSONSchemaType<ZodEmitterOptions> = {
	type: "object",
	additionalProperties: false,
	properties: {
		"output-dir": { type: "string", nullable: true },
		"output-file": { type: "string", nullable: true, default: "schemas.ts" },
		"package-name": { type: "string", nullable: true },
		"package-version": { type: "string", nullable: true },
		"package-json": {
			type: "object",
			nullable: true,
			additionalProperties: true,
			required: [],
		},
		"emit-readme": { type: "boolean", nullable: true, default: true },
		"emit-middleware": { type: "boolean", nullable: true, default: true },
		"open-decode": { type: "boolean", nullable: true, default: false },
		"emit-constants": { type: "boolean", nullable: true, default: false },
		"record-key-max-length": { type: "integer", nullable: true, minimum: 0 },
		"middleware-file": {
			type: "string",
			nullable: true,
			default: "middleware.ts",
		},
	},
	required: [],
};

export const $lib = createTypeSpecLibrary({
	name: "@kattebak/typespec-zod-emitter",
	diagnostics: {
		"schema-name-qualified": {
			severity: "warning",
			messages: {
				default: paramMessage`"${"name"}" is declared in more than one namespace; emitting it as "${"qualified"}Schema".`,
			},
		},
		"invalid-bound-names": {
			severity: "warning",
			messages: {
				default: paramMessage`"x-bound-names" on "${"name"}" needs two names and a scalar with both @minValue and @maxValue; no constant is emitted for it.`,
			},
		},
		"duplicate-schema-name": {
			severity: "error",
			messages: {
				default: paramMessage`"${"name"}Schema" is emitted by more than one declaration and the namespace path does not tell them apart. Rename one of the declarations.`,
			},
		},
	},
	emitter: {
		options: emitterOptionsSchema,
	},
});

export const { reportDiagnostic } = $lib;
