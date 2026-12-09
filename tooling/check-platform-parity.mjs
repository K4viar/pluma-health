import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync, Visitor } from "oxc-parser";

function source(root, file) {
  const parsed = parseSync(file, readFileSync(join(root, file), "utf8"));
  if (parsed.errors.length) throw new Error("Unable to parse " + file);
  return parsed.program;
}

function property(object, name) {
  if (object?.type !== "ObjectExpression") return undefined;
  return object.properties.find(
    (entry) => entry.type === "Property" && !entry.computed && entry.key.name === name,
  )?.value;
}

function variable(ast, name) {
  let value;
  new Visitor({
    VariableDeclarator(node) {
      if (node.id.name === name) value = node.init;
    },
  }).visit(ast);
  while (value?.type === "TSAsExpression" || value?.type === "TSSatisfiesExpression")
    value = value.expression;
  return value;
}

function literals(type) {
  if (type?.type === "TSUnionType") return type.types.flatMap(literals);
  if (type?.type === "TSLiteralType" && typeof type.literal.value === "string")
    return [type.literal.value];
  throw new Error("Expected a string literal or union");
}

function unionMembers(ast, alias, name) {
  let annotation;
  new Visitor({
    TSTypeAliasDeclaration(node) {
      if (node.id.name === alias) annotation = node.typeAnnotation;
    },
  }).visit(ast);
  if (annotation?.type !== "TSUnionType") throw new Error("Expected union " + alias);
  return annotation.types.flatMap((type) => {
    if (type.type !== "TSTypeLiteral") throw new Error("Invalid type member in " + alias);
    const entry = type.members.find((member) => member.key?.name === name);
    return literals(entry?.typeAnnotation?.typeAnnotation);
  });
}

function webRoutes(ast) {
  const routes = new Map();
  const names = new Map();
  const builders = new Set(["createRoute"]);
  for (const node of ast.body) {
    if (node.type !== "ImportDeclaration" || node.source.value !== "@tanstack/react-router")
      continue;
    for (const specifier of node.specifiers)
      if (specifier.imported?.name === "createRoute") builders.add(specifier.local.name);
  }
  new Visitor({
    VariableDeclarator(node) {
      if (node.init && node.id.name) names.set(node.init.start, node.id.name);
    },
    CallExpression(call) {
      if (!builders.has(call.callee.name)) return;
      const path = property(call.arguments[0], "path")?.value;
      const parent = property(call.arguments[0], "getParentRoute")?.body?.name;
      if (typeof path !== "string" || !parent)
        throw new Error("Expected literal Web route path and parent");
      routes.set(names.get(call.start) ?? call.start, { path, parent });
    },
  }).visit(ast);
  function resolve(id, visited = new Set()) {
    if (id === "rootRoute") return "";
    const route = routes.get(id);
    if (!route || visited.has(id)) throw new Error("Unresolvable Web route " + id);
    visited.add(id);
    const prefix = resolve(route.parent, visited);
    return prefix + (route.path.startsWith("/") ? route.path : "/" + route.path);
  }
  if (!routes.size) throw new Error("No Web routes found");
  return Array.from(routes.keys(), (id) => "rota:" + resolve(id));
}

function sections(root, file, variableName, group) {
  const names = Array.isArray(variableName) ? variableName : [variableName];
  return names.flatMap((name) => {
    const array = variable(source(root, file), name);
    if (array?.type !== "ArrayExpression" || !array.elements.length)
      throw new Error("Expected sections array " + name + " in " + file);
    return array.elements.map((entry) => {
      const id = (entry?.type === "ArrayExpression" ? entry.elements[0] : property(entry, "id"))
        ?.value;
      if (typeof id !== "string") throw new Error("Expected literal section in " + file);
      return group + ":" + id;
    });
  });
}

function documentedSurfaces(root) {
  const markdown = readFileSync(join(root, "docs/architecture/multiplatform-parity.md"), "utf8");
  const section = markdown.match(
    /^## Rotas e capacidades\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/mu,
  )?.[1];
  if (!section) throw new Error("Missing parity inventory table");
  const web = [];
  const android = [];
  for (const line of section.split(/\r?\n/u)) {
    if (!line.startsWith("|")) continue;
    const [, , webCell, androidCell] = line.split("|");
    for (const [cell, keys] of [
      [webCell, web],
      [androidCell, android],
    ]) {
      for (const [, key] of cell.matchAll(/`([^`]+)`/gu)) keys.push(key);
    }
  }
  return { Web: web, Android: android };
}

export function checkPlatformParity(root = process.cwd()) {
  const android = "apps/android/src/";
  const web = "apps/web/src/";
  const expected = {
    Web: [
      ...webRoutes(source(root, web + "router.tsx")),
      ...sections(root, web + "features/patient-detail/index.tsx", "patientTabs", "prontuario"),
      ...sections(root, web + "features/library/library-hub-page.tsx", "sections", "biblioteca"),
      ...sections(
        root,
        web + "features/settings/settings-page.tsx",
        ["dailySections", "adminSections"],
        "configuracoes",
      ),
    ],
    Android: [
      ...unionMembers(source(root, android + "navigation.ts"), "Route", "name").map(
        (id) => "rota:" + id,
      ),
      ...unionMembers(source(root, android + "App.tsx"), "Gate", "kind").map(
        (id) => "acesso:" + id,
      ),
      ...sections(root, android + "screens/patients/chart.tsx", "tabs", "prontuario"),
      ...sections(root, android + "screens/library.tsx", "sections", "biblioteca"),
      ...sections(root, android + "screens/settings.tsx", "pages", "configuracoes"),
    ],
  };
  const documented = documentedSurfaces(root);
  const errors = [];
  for (const [platform, entries] of Object.entries(expected)) {
    const actual = new Set(documented[platform]);
    for (const key of new Set(entries))
      if (!actual.has(key)) errors.push(platform + " missing from parity matrix: " + key);
    for (const key of actual)
      if (!entries.includes(key)) errors.push(platform + " stale in parity matrix: " + key);
    if (actual.size !== documented[platform].length)
      errors.push(platform + " contains duplicate parity entries");
  }
  return errors;
}

if (import.meta.main) {
  const errors = checkPlatformParity();
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Web and Android routes and clinical sections match the parity matrix.");
  }
}
