import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { topicChoices } from './worker/topics.js';
import { flagCodes } from './server/country.js';

const output = new URL('./dist/', import.meta.url);
const source = new URL('./worker/', import.meta.url);
const template = await readFile(new URL('index.html', source), 'utf8');

const options = topicChoices.map(({value,label,description},index) => `
 <label class="topic">
  <input type="radio" name="topic" value="${value}" data-label="${label}" ${index===0?'checked':''}>
  <span class="topic-card">
   <span class="topic-icon ${value}"><svg class="icon" aria-hidden="true"><use href="#icon-${value}"></use></svg></span>
   <span class="topic-copy"><strong>${label}</strong><span>${description}</span></span>
   <span class="radio-dot" aria-hidden="true"></span>
  </span>
 </label>`).join('');
const html=template.replace('<!-- topic options -->',options);

await rm(output, { recursive: true, force: true });
const flags = new URL('flags/', output);
const flagPackage = import.meta.resolve('flag-icons/package.json');
await mkdir(flags, { recursive: true });
await Promise.all([
  writeFile(new URL('index.html', output), html),
  copyFile(new URL('LICENSE', flagPackage), new URL('LICENSE.txt', flags)),
  ...Array.from(flagCodes, code =>
    copyFile(new URL('flags/4x3/' + code + '.svg', flagPackage), new URL(code + '.svg', flags))
  ),
  ...['app.js', 'style.css', 'phone-line.webp', 'moderation.html', 'moderation.js', 'moderation.css'].map(file =>
    copyFile(new URL(file, source), new URL(file, output))
  ),
]);
