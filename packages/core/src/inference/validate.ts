import { BadAnswer, type JsonSchema, type Result } from "./contract";

/** Why `v` is not of the shape `s`, or undefined. The message names a path and a type, never a value. */
export function checkShape(v: unknown, s: JsonSchema, at = "$"): string | undefined {
  if ("anyOf" in s) return s.anyOf.some((o) => !checkShape(v, o, at)) ? undefined : `${at}: matches no alternative`;
  switch (s.type) {
    case "object": {
      if (typeof v !== "object" || v === null || Array.isArray(v)) return `${at}: not an object`;
      const o = v as Record<string, unknown>;
      for (const k of s.required) if (!Object.hasOwn(o, k)) return `${at}.${k}: missing`;
      for (const k of Object.keys(o)) {
        if (!Object.hasOwn(s.properties, k)) return `${at}: unexpected property`;
        const why = checkShape(o[k], s.properties[k]!, `${at}.${k}`);
        if (why) return why;
      }
      return;
    }
    case "array": {
      if (!Array.isArray(v)) return `${at}: not an array`;
      for (let i = 0; i < v.length; i++) {
        const why = checkShape(v[i], s.items, `${at}[${i}]`);
        if (why) return why;
      }
      return;
    }
    case "string":
      return typeof v === "string" && (!s.enum || s.enum.includes(v)) ? undefined : `${at}: not an allowed string`;
    case "integer":
      return Number.isSafeInteger(v) ? undefined : `${at}: not an integer`;
    case "number":
      return Number.isFinite(v) ? undefined : `${at}: not a number`;
    case "boolean":
      return typeof v === "boolean" ? undefined : `${at}: not a boolean`;
    case "null":
      return v === null ? undefined : `${at}: not null`;
    default:
      return `${at}: unsupported schema`;
  }
}

/** The host's own check of an answer, whatever the provider promises. */
export function answer(text: unknown, schema: JsonSchema, meta: Omit<Result, "json">): Result {
  if (typeof text !== "string" || !text) throw new BadAnswer("the model answered without text");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BadAnswer("the answer is not JSON"); // the parser's message would quote the answer
  }
  const why = checkShape(json, schema);
  if (why) throw new BadAnswer(`the answer does not match the schema (${why})`);
  return { json, ...meta };
}
