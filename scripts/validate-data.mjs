#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = join(ROOT, "src", "data");

const PRICING = ["free", "freemium", "paid", "varies"];
const COMMERCIAL_USE = ["yes", "limited", "varies", "no", "attribution"];

const REQUIRED_STRING_FIELDS = ["id", "name", "url", "category", "type"];
const BOOLEAN_FIELDS = ["popular", "featured"];
const KNOWN_FIELDS = [
  ...REQUIRED_STRING_FIELDS,
  "description",
  "tags",
  "pricing",
  "commercialUse",
  ...BOOLEAN_FIELDS,
];

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const errors = [];
const warnings = [];
const err = (where, msg) => errors.push(`ERR: ${where}: ${msg}`);
const warn = (where, msg) => warnings.push(`WARN: ${where}: ${msg}`);

const isObject = (v) =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === "string" && v.trim() !== "";

function load(file) {
  try {
    return JSON.parse(readFileSync(join(DATA_DIR, file), "utf8"));
  } catch (e) {
    err(file, `could not read or parse (${e.message})`);
    return null;
  }
}

function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...Array(b.length).fill(0),
  ]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
  return dp[a.length][b.length];
}

function suggest(value, validIds) {
  let best = null;
  let bestDist = Infinity;
  for (const id of validIds) {
    const d = levenshtein(value.toLowerCase(), id);
    if (d < bestDist) [best, bestDist] = [id, d];
  }
  return best !== null && bestDist <= Math.max(2, Math.floor(value.length / 3))
    ? ` Did you mean "${best}"?`
    : "";
}

function validateRefs(file, items) {
  const ids = new Set();
  const names = new Set();

  if (!Array.isArray(items)) {
    err(file, "expected an array");
    return ids;
  }

  items.forEach((item, i) => {
    const where = `${file}[${i}]`;
    if (!isObject(item)) return err(where, "expected an object");

    for (const key of Object.keys(item)) {
      if (key !== "id" && key !== "name") err(where, `unknown field "${key}"`);
    }

    if (!isNonEmptyString(item.id)) {
      err(where, "id must be a non-empty string");
    } else {
      if (!ID_PATTERN.test(item.id))
        err(where, `id "${item.id}" must be kebab-case`);
      if (ids.has(item.id)) err(where, `duplicate id "${item.id}"`);
      ids.add(item.id);
    }

    if (!isNonEmptyString(item.name)) {
      err(where, "name must be a non-empty string");
    } else {
      const key = item.name.trim().toLowerCase();
      if (names.has(key)) err(where, `duplicate name "${item.name}"`);
      names.add(key);
    }
  });

  return ids;
}

function checkRef(where, field, value, validIds, file) {
  if (!validIds.has(value)) {
    err(
      where,
      `${field} "${value}" not found in ${file}.${suggest(value, validIds)}`,
    );
  }
}

function checkEnum(where, r, field, allowed) {
  if (!(field in r)) return;
  if (!allowed.includes(r[field])) {
    err(
      where,
      `${field} ${JSON.stringify(r[field])} must be one of: ${allowed.join(", ")}`,
    );
  }
}

function validateResources(items, { categoryIds, typeIds, tagIds }) {
  const file = "resources.json";
  if (!Array.isArray(items)) return err(file, "expected an array");

  const seenIds = new Set();
  const seenUrls = new Map();

  items.forEach((r, i) => {
    if (!isObject(r)) return err(`${file}[${i}]`, "expected an object");
    const where = `${file}[${i}]${isNonEmptyString(r.id) ? ` (${r.id})` : ""}`;

    for (const key of Object.keys(r)) {
      if (!KNOWN_FIELDS.includes(key)) err(where, `unknown field "${key}"`);
    }

    for (const field of REQUIRED_STRING_FIELDS) {
      if (!(field in r)) err(where, `missing required field "${field}"`);
      else if (!isNonEmptyString(r[field]))
        err(where, `"${field}" must be a non-empty string`);
    }

    if (isNonEmptyString(r.id)) {
      if (!ID_PATTERN.test(r.id)) err(where, `id "${r.id}" must be kebab-case`);
      if (seenIds.has(r.id)) err(where, `duplicate id "${r.id}"`);
      seenIds.add(r.id);
    }

    if (isNonEmptyString(r.url)) {
      try {
        const u = new URL(r.url);
        if (!["http:", "https:"].includes(u.protocol))
          err(where, "url must start with http(s)://");
        const key = `${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, "")}${u.search}`;
        if (seenUrls.has(key))
          warn(where, `url duplicates ${seenUrls.get(key)}`);
        else seenUrls.set(key, r.id ?? `#${i}`);
      } catch {
        err(where, `invalid url "${r.url}"`);
      }
    }

    if (isNonEmptyString(r.category))
      checkRef(where, "category", r.category, categoryIds, "categories.json");
    if (isNonEmptyString(r.type))
      checkRef(where, "type", r.type, typeIds, "resource-types.json");

    if ("description" in r) {
      if (typeof r.description !== "string")
        err(where, '"description" must be a string');
      else if (r.description.trim() === "")
        warn(where, '"description" is empty; omit the field instead');
    }

    if ("tags" in r) {
      if (!Array.isArray(r.tags)) {
        err(where, '"tags" must be an array');
      } else {
        const seenTags = new Set();
        r.tags.forEach((tag) => {
          if (!isNonEmptyString(tag))
            return err(
              where,
              `tag must be a non-empty string (got ${JSON.stringify(tag)})`,
            );
          if (seenTags.has(tag)) err(where, `tag "${tag}" is repeated`);
          seenTags.add(tag);
          checkRef(where, "tag", tag, tagIds, "tags.json");
        });
      }
    }

    checkEnum(where, r, "pricing", PRICING);
    checkEnum(where, r, "commercialUse", COMMERCIAL_USE);

    for (const field of BOOLEAN_FIELDS) {
      if (field in r && typeof r[field] !== "boolean") {
        err(
          where,
          `"${field}" must be true or false (got ${JSON.stringify(r[field])})`,
        );
      }
    }
  });
}

const resources = load("resources.json");
const categories = load("categories.json");
const types = load("resource-types.json");
const tags = load("tags.json");

if (resources && categories && types && tags) {
  const refs = {
    categoryIds: validateRefs("categories.json", categories),
    typeIds: validateRefs("resource-types.json", types),
    tagIds: validateRefs("tags.json", tags),
  };
  validateResources(resources, refs);
}

if (warnings.length)
  console.warn(`\nWarnings (${warnings.length}):\n${warnings.join("\n")}`);

if (errors.length) {
  console.error(
    `\nData validation failed with ${errors.length} error(s):\n${errors.join("\n")}\n`,
  );
  process.exit(1);
}

console.log(`Data is valid (${resources.length} resources)`);
