/**
 * Custom Oxlint plugin: warns when a type/interface mixes boolean flag(s)
 * with optional state fields instead of using a discriminated union.
 *
 * Example that triggers:
 *   type Session = { authed: boolean; deviceId?: string; planMode?: boolean };
 *
 * Example that passes:
 *   type Session =
 *     | { phase: "connecting"; ip: string }
 *     | { phase: "ready"; ip: string; deviceId: string };
 */

function isBooleanType(typeNode) {
  if (!typeNode) return false;
  if (typeNode.type === "TSBooleanKeyword") return true;
  if (typeNode.type === "TSUnionType" && Array.isArray(typeNode.types)) {
    const nonNullish = typeNode.types.filter(
      (t) => t.type !== "TSUndefinedKeyword" && t.type !== "TSNullKeyword",
    );
    return nonNullish.length === 1 && nonNullish[0].type === "TSBooleanKeyword";
  }
  return false;
}

function isStringOrBooleanLiteral(typeNode) {
  return (
    typeNode?.type === "TSLiteralType" &&
    (typeof typeNode.literal?.value === "string" || typeof typeNode.literal?.value === "boolean")
  );
}

function propName(member) {
  if (member.key?.type === "Identifier") return member.key.name;
  if (member.key?.type === "Literal") return String(member.key.value);
  return "<prop>";
}

function hasNullishUnion(typeNode) {
  return (
    typeNode?.type === "TSUnionType" &&
    Array.isArray(typeNode.types) &&
    typeNode.types.some((t) => t.type === "TSUndefinedKeyword")
  );
}

const OPTIONS_NAME_RE = /(Options|Config|Settings|Props|Params)$/;

function checkMembers(context, reportNode, typeName, members) {
  if (!Array.isArray(members) || members.length < 2) return;
  if (OPTIONS_NAME_RE.test(typeName)) return;

  const props = members.filter((m) => m.type === "TSPropertySignature");

  // Already carries a literal discriminant tag (e.g. `phase: "ready"`, `ok: true`, `t: "hello"`).
  if (props.some((p) => !p.optional && isStringOrBooleanLiteral(p.typeAnnotation?.typeAnnotation))) {
    return;
  }

  const boolFlags = [];
  const otherOptionals = [];

  for (const prop of props) {
    const typeNode = prop.typeAnnotation?.typeAnnotation;
    const isOpt = Boolean(prop.optional) || hasNullishUnion(typeNode);
    if (isBooleanType(typeNode)) {
      boolFlags.push(propName(prop));
    } else if (isOpt) {
      otherOptionals.push(propName(prop));
    }
  }

  if (boolFlags.length >= 1 && otherOptionals.length >= 1) {
    context.report({
      node: reportNode,
      message:
        `Type "${typeName}" mixes boolean flag(s) (${boolFlags.join(", ")}) with optional field(s) (${otherOptionals.join(", ")}). ` +
        `Consider modeling distinct states as a discriminated union so state-specific fields cannot exist in invalid states.`,
    });
  }
}

function isInsideUnion(node) {
  let cur = node.parent;
  while (cur) {
    if (cur.type === "TSUnionType") return true;
    if (
      cur.type === "TSTypeAliasDeclaration" ||
      cur.type === "TSInterfaceDeclaration" ||
      cur.type === "Program"
    ) {
      return false;
    }
    cur = cur.parent;
  }
  return false;
}

const plugin = {
  meta: {
    name: "state-modeling",
  },
  rules: {
    "prefer-discriminated-union": {
      meta: {
        type: "suggestion",
        docs: {
          description:
            "Warn when an object type mixes boolean flags with optional fields instead of using a discriminated union.",
        },
      },
      create(context) {
        return {
          TSInterfaceDeclaration(node) {
            checkMembers(context, node.id, node.id.name, node.body?.body);
          },
          TSTypeAliasDeclaration(node) {
            const ann = node.typeAnnotation;
            if (!ann) return;
            if (ann.type === "TSTypeLiteral" && !isInsideUnion(ann)) {
              checkMembers(context, node.id, node.id.name, ann.members);
              return;
            }
            if (ann.type === "TSIntersectionType" && Array.isArray(ann.types)) {
              const members = ann.types
                .filter((t) => t.type === "TSTypeLiteral")
                .flatMap((t) => t.members ?? []);
              checkMembers(context, node.id, node.id.name, members);
            }
          },
        };
      },
    },
  },
};

export default plugin;
