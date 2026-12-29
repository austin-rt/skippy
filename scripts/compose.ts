// compose.ts <layer> <out>: joins a team's own .rulesync files to this package's and writes the tree rulesync generates
// from. layer.json in the layer names what it takes from .rulesync/ here and the team's plugin. The layer's own files go over
// those, and in its markdown a line `<!-- skippy rules/testing.md +1 -->` becomes that file of this package.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const LAYER_FILE = 'layer.json';
const INCLUDE = /^<!-- skippy (\S+?)(?: \+(\d))? -->$/gmu;
const FRONTMATTER = /^---\n[\s\S]*?\n---\n+/u;

export interface Layer {
  plugin: string;
  take: string[];
}

const isLayer = (value: unknown): value is Layer =>
  typeof value === 'object' && value !== null && 'plugin' in value && typeof value.plugin === 'string'
  && 'take' in value && Array.isArray(value.take) && value.take.every((name) => typeof name === 'string');

/** Markdown with each include line replaced: a file's headings moved down as many levels as the line says, and its
 * frontmatter left out unless the line opens the markdown. */
export function expand(markdown: string, read: (file: string) => string): string {
  return markdown.replaceAll(INCLUDE, (_line, file: string, down: string | undefined, at: number) => {
    const text = at === 0 ? read(file) : read(file).replace(FRONTMATTER, '');
    return text.trimEnd().replaceAll(/^#+ /gmu, (heading) => '#'.repeat(Number(down ?? 0)) + heading);
  });
}

export function compose(layer: string, out: string, source = PACKAGE): void {
  const given: unknown = JSON.parse(fs.readFileSync(path.join(layer, LAYER_FILE), 'utf8'));
  if (!isLayer(given)) throw new Error(`${path.join(layer, LAYER_FILE)} needs a plugin name and a list of what to take`);
  for (const name of given.take) fs.cpSync(path.join(source, '.rulesync', name), path.join(out, name), { recursive: true });
  fs.cpSync(layer, out, { recursive: true, filter: (file) => path.relative(layer, file) !== LAYER_FILE });
  for (const file of fs.readdirSync(out, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.md'))) {
    const place = path.join(out, file);
    const text = expand(fs.readFileSync(place, 'utf8'), (name) => fs.readFileSync(path.join(source, name), 'utf8'));
    fs.writeFileSync(place, text.replaceAll('<plugin>:', `${given.plugin}:`));
  }
}

if (import.meta.main) {
  const [layer, out] = process.argv.slice(2);
  if (layer === undefined || out === undefined) throw new Error('usage: compose.ts <layer> <out>');
  compose(layer, out);
}
