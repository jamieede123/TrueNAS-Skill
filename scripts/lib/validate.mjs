// A small JSON Schema checker for the subset TrueNAS's API models produce.
const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
const isType = (v, type) => [].concat(type).some((t) => t === typeOf(v) || (t === "number" && typeof v === "number"));

// Positional params are checked against the schema's properties in order.
export function validate(schema, params) {
  if (!Array.isArray(params)) return ["parameters must be a JSON array"];
  const names = Object.keys(schema.properties ?? {});
  if (params.length > names.length) return [`takes at most ${names.length} parameter(s), got ${params.length}`];
  const errors = [];
  names.forEach((name, i) => {
    if (i < params.length) check(schema.properties[name], params[i], name, schema.$defs ?? {}, errors);
    else if (schema.required?.includes(name)) errors.push(`missing parameter ${i + 1}: ${name}`);
  });
  return errors;
}

function check(schema, value, path, defs, errors) {
  if (schema === true || !schema) return;
  if (schema.$ref) return check(defs[schema.$ref.split("/").pop()], value, path, defs, errors);
  for (const part of schema.allOf ?? []) check(part, value, path, defs, errors);
  const options = schema.anyOf ?? schema.oneOf;
  if (options) {
    let best = null;
    for (const option of options) {
      const found = [];
      check(option, value, path, defs, found);
      if (!found.length) { best = null; break; }
      // Report the closest match: an option of the right type beats a wrong type.
      const score = found.length + (found.some((e) => e.startsWith(`${path} must be a `)) ? 100 : 0)
        + (found.some((e) => e.includes("must be one of")) ? 10 : 0);
      if (!best || score < best.score) best = { score, found };
    }
    if (best) errors.push(...best.found);
    return;
  }
  // TrueNAS sends and accepts dates as {"$date": milliseconds}.
  if (schema.format === "date-time" && typeof value?.$date === "number") return;
  if (schema.type && !isType(value, schema.type)) {
    errors.push(`${path} must be a ${[].concat(schema.type).join(" or ")}`);
    return;
  }
  const allowed = schema.enum ?? ("const" in schema ? [schema.const] : null);
  if (allowed && !allowed.includes(value)) errors.push(`${path} must be one of ${allowed.map((v) => JSON.stringify(v)).join(", ")}`);
  if (typeof value === "number") {
    if (value < schema.minimum || value <= schema.exclusiveMinimum) errors.push(`${path} is too small`);
    if (value > schema.maximum || value >= schema.exclusiveMaximum) errors.push(`${path} is too large`);
  }
  if (typeof value === "string") {
    if (value.length < schema.minLength) errors.push(`${path} is too short`);
    if (value.length > schema.maxLength) errors.push(`${path} is too long`);
  }
  if (Array.isArray(value)) {
    if (schema.prefixItems) value.forEach((v, i) => check(schema.prefixItems[i] ?? schema.items, v, `${path}[${i}]`, defs, errors));
    else if (schema.items) value.forEach((v, i) => check(schema.items, v, `${path}[${i}]`, defs, errors));
  } else if (value && typeof value === "object") {
    const properties = schema.properties ?? {};
    for (const name of schema.required ?? []) if (!(name in value)) errors.push(`${path}.${name} is required`);
    for (const [name, v] of Object.entries(value)) {
      if (Object.hasOwn(properties, name)) check(properties[name], v, `${path}.${name}`, defs, errors);
      else if (schema.additionalProperties === false) errors.push(`${path}.${name} is not a known field`);
      else if (typeof schema.additionalProperties === "object") check(schema.additionalProperties, v, `${path}.${name}`, defs, errors);
    }
  }
}
