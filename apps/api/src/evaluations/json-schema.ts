import { type JsonSchema } from '@llm-trace/contracts';

/** Explains the first way in which a value does not match the schema. */
export function jsonSchemaProblem(
  schema: JsonSchema,
  value: unknown,
  path = '$',
): string | undefined {
  const types = schema.type === undefined ? undefined : [schema.type].flat();
  if (types !== undefined && !types.some((type) => hasType(value, type))) {
    return `${path} is not of type ${types.join(' or ')}`;
  }
  if (schema.enum !== undefined && !schema.enum.includes(value as string)) {
    return `${path} is not one of the allowed values`;
  }
  if (schema.const !== undefined && value !== schema.const) {
    return `${path} is not the required value`;
  }
  if (typeof value === 'number') {
    return boundsProblem(value, schema.minimum, schema.maximum, path);
  }
  if (typeof value === 'string') {
    // Counts characters rather than UTF-16 units, as JSON Schema asks for.
    const length = Array.from(value).length;
    return boundsProblem(length, schema.minLength, schema.maxLength, `the length of ${path}`);
  }
  if (Array.isArray(value)) return arrayProblem(schema, value, path);
  if (typeof value === 'object' && value !== null) return objectProblem(schema, value, path);
  return undefined;
}

function arrayProblem(schema: JsonSchema, value: unknown[], path: string): string | undefined {
  const { items, minItems, maxItems } = schema;
  const problem = boundsProblem(value.length, minItems, maxItems, `the length of ${path}`);
  if (problem !== undefined || items === undefined) return problem;
  return firstProblem(value.entries(), ([i, item]) =>
    jsonSchemaProblem(items, item, `${path}[${i}]`),
  );
}

function objectProblem(schema: JsonSchema, value: object, path: string): string | undefined {
  const { properties = {}, required = [], additionalProperties = true } = schema;
  const missing = required.find((key) => !Object.hasOwn(value, key));
  if (missing !== undefined) return `${path} has no property "${missing}"`;
  return firstProblem(Object.entries(value), ([key, child]) => {
    const property = Object.hasOwn(properties, key) ? properties[key] : undefined;
    if (property !== undefined) return jsonSchemaProblem(property, child, `${path}.${key}`);
    return additionalProperties ? undefined : `${path} has an unexpected property "${key}"`;
  });
}

function boundsProblem(
  value: number,
  min: number | undefined,
  max: number | undefined,
  what: string,
): string | undefined {
  if (min !== undefined && value < min) return `${what} is below ${min}`;
  if (max !== undefined && value > max) return `${what} is above ${max}`;
  return undefined;
}

function firstProblem<Item>(
  items: Iterable<Item>,
  check: (item: Item) => string | undefined,
): string | undefined {
  for (const item of items) {
    const problem = check(item);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

function hasType(value: unknown, type: string): boolean {
  switch (type) {
    case 'null':
      return value === null;
    case 'array':
      return Array.isArray(value);
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'integer':
      return Number.isInteger(value);
    default:
      return typeof value === type;
  }
}
