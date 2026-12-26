// Intern repeated schema nodes locally. Never share references across MCP tools.
type Node = Record<string, unknown>;
export function compactContract(schema: Node) {
  const definitions: Node = { ...(schema.$defs as Node) };
  const count = new Map<string, number>(),
    refs = new Map<string, string>();
  function walk(value: unknown, emit: boolean): unknown {
    if (Array.isArray(value)) return value.map((item) => walk(item, emit));
    if (!value || typeof value !== "object") return value;
    const node = value as Node;
    const json = JSON.stringify(node);
    const eligible =
      json.length > 72 &&
      (typeof node.type === "string" || Array.isArray(node.oneOf) || Array.isArray(node.anyOf));
    if (eligible && !emit) count.set(json, (count.get(json) ?? 0) + 1);
    const share = emit && eligible && (count.get(json) ?? 0) > 1;
    if (share && refs.has(json)) return { $ref: refs.get(json) };
    const copy = Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v, emit)]));
    if (!share) return copy;
    const name = "shared" + refs.size;
    if (Object.prototype.hasOwnProperty.call(definitions, name)) throw Error("Schema name collision");
    definitions[name] = copy;
    const ref = "#/$defs/" + name;
    refs.set(json, ref);
    return { $ref: ref };
  }
  walk(schema, false);
  const result = walk(schema, true) as Node;
  return { ...result, $defs: { ...definitions, ...(result.$defs as Node) } };
}
